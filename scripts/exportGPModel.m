function exportGPModel(model, outputFilename)
% EXPORTGPMODEL  Export a MATLAB RegressionGP model to a .mat file for
%                conversion to MessagePack via gp_convert.py.
%
%   exportGPModel(model, outputFilename)
%
%   Validates that the model uses configurations that are supported by the
%   target inference code, then writes all parameters needed to reproduce
%   the predictFcn / predict output to a JSON file, including the lower
%   Cholesky factor of (K + sigma^2*I) for efficient uncertainty estimation.
%
%   Supported configurations
%   ------------------------
%   KernelFunction  : 'ardrationalquadratic' (case-insensitive)
%   BasisFunction   : 'constant' or 'none'
%   PredictMethod   : 'exact'
%   FitMethod       : 'exact' (sparse methods produce different Alpha)
%
%   Arguments
%   ---------
%   model          : RegressionGP object returned by fitrgp()
%   outputFilename : Path for the output .mat file (string or char)
%
%   Output .mat fields
%   ------------------
%   kernel              : kernel name string
%   basis_function      : basis function name string
%   predict_method      : prediction method string
%   fit_method          : fit method string
%   standardized        : bool — whether inputs were standardized at fit time
%                         (read from ModelParameters.Standardize, authoritative)
%   n_predictors        : number of predictor variables (d)
%   n_train             : number of training / active-set observations
%   predictor_names     : array of predictor names (length d)
%   predictor_location  : mean used for standardization (length d);
%                         all zeros if Standardize was false
%   predictor_scale     : std  used for standardization (length d);
%                         all ones  if Standardize was false
%   beta                : basis function coefficient(s)
%   sigma               : estimated noise standard deviation
%   kernel_parameters   : struct with fields
%       length_scales   : per-predictor length scales (length d)
%       alpha           : scale-mixture parameter (scalar)   [AlphaRQ]
%       sigma_f         : signal standard deviation (scalar) [SigmaF]
%   alpha_vec           : pre-computed prediction weights (length n_train)
%   y_train             : training response values (length n_train), needed
%                         to recompute alpha_vec when predictors are removed
%   active_set_vectors  : training X in STANDARDIZED space (as stored
%                         internally by MATLAB — do NOT re-standardize
%                         in inference code), (n_train x d), row-major
%   cholesky_L_flat     : lower triangle of the Cholesky factor L of
%                         (K + sigma^2*I), stored row by row as a flat
%                         array of length n_train*(n_train+1)/2.
%                         Element (i,j) with j<=i (0-based) is at index
%                         i*(i+1)/2+j.  The Python converter reconstructs
%                         the full L and stores it in the .msgpack file.

    % ------------------------------------------------------------------ %
    %  0. Input checking                                                   %
    % ------------------------------------------------------------------ %
    if nargin ~= 2
        error('exportGPModel:badArgs', ...
            'Usage: exportGPModel(model, outputFilename)');
    end

    if ~isa(model, 'RegressionGP') && ...
       ~isa(model, 'classreg.learning.regr.RegressionGP')
        error('exportGPModel:wrongType', ...
            'model must be a RegressionGP object (returned by fitrgp).');
    end

    outputFilename = char(outputFilename);

    % ------------------------------------------------------------------ %
    %  1. Validate supported configurations                                %
    % ------------------------------------------------------------------ %
    SUPPORTED_KERNELS       = {'ardrationalquadratic'};
    SUPPORTED_BASIS         = {'constant', 'none'};
    SUPPORTED_PREDICTMETHOD = {'exact'};
    SUPPORTED_FITMETHOD     = {'exact'};

    kernelName   = lower(model.KernelFunction);
    basisName    = lower(model.BasisFunction);
    predictMeth  = lower(model.PredictMethod);
    fitMeth      = lower(model.FitMethod);

    if ~ismember(kernelName, SUPPORTED_KERNELS)
        error('exportGPModel:unsupportedKernel', ...
            ['Kernel "%s" is not supported by the target inference code.\n' ...
             'Supported kernels: %s'], ...
            model.KernelFunction, strjoin(SUPPORTED_KERNELS, ', '));
    end

    if ~ismember(basisName, SUPPORTED_BASIS)
        error('exportGPModel:unsupportedBasis', ...
            ['BasisFunction "%s" is not supported by the target inference code.\n' ...
             'Supported basis functions: %s'], ...
            model.BasisFunction, strjoin(SUPPORTED_BASIS, ', '));
    end

    if ~ismember(predictMeth, SUPPORTED_PREDICTMETHOD)
        error('exportGPModel:unsupportedPredictMethod', ...
            ['PredictMethod "%s" is not supported by the target inference code.\n' ...
             'Supported prediction methods: %s\n' ...
             'Sparse methods (sd, sr, fic, bcd) use a different Alpha formula.'], ...
            model.PredictMethod, strjoin(SUPPORTED_PREDICTMETHOD, ', '));
    end

    if ~ismember(fitMeth, SUPPORTED_FITMETHOD)
        warning('exportGPModel:nonExactFit', ...
            ['FitMethod is "%s". The Alpha vector may differ from the exact method.\n' ...
             'Inference code assumes exact fitting. Results may be inaccurate.'], ...
            model.FitMethod);
    end

    % ------------------------------------------------------------------ %
    %  2. Extract dimensions                                               %
    % ------------------------------------------------------------------ %
    d       = numel(model.PredictorNames);
    n_train = size(model.ActiveSetVectors, 1);

    % Warn if the flat Cholesky triangle will be large in the JSON
    chol_mb = (n_train * (n_train + 1) / 2 * 8) / 1e6;   % lower triangle only
    if chol_mb > 25
        warning('exportGPModel:largeCholesky', ...
            ['The flat Cholesky triangle (n_train=%d) will be approximately %.0f MB.\n' ...
             'Consider whether this is acceptable for your deployment target.'], ...
            n_train, chol_mb);
    end

    % ------------------------------------------------------------------ %
    %  3. Kernel parameters                                                %
    % ------------------------------------------------------------------ %
    % For ARDRationalQuadratic the observed KernelParameters layout is:
    %   [sigma_1, ..., sigma_d,  AlphaRQ,  SigmaF]
    % i.e. d length scales, then the scale-mixture alpha, then signal std.
    kp = model.KernelInformation.KernelParameters;

    expectedKPLen = d + 2;
    if numel(kp) ~= expectedKPLen
        error('exportGPModel:unexpectedKernelParams', ...
            ['Expected %d kernel parameters for ARDRationalQuadratic with %d predictors\n' ...
             '(d length scales + AlphaRQ + SigmaF), but found %d.\n' ...
             'Check KernelInformation.KernelParameterNames for the actual layout.'], ...
            expectedKPLen, d, numel(kp));
    end

    % Sanity-check parameter name ordering
    kpNames = model.KernelInformation.KernelParameterNames;
    if ~isempty(kpNames)
        lastName       = lower(kpNames{end});
        secondLastName = lower(kpNames{end-1});
        if ~contains(lastName, 'sigma') || ~contains(secondLastName, 'alpha')
            warning('exportGPModel:unexpectedParamOrder', ...
                ['KernelParameterNames do not end with [..., AlphaRQ, SigmaF] as expected.\n' ...
                 'Last two names are: "%s", "%s".\n' ...
                 'Please verify the kernel_parameters layout in the JSON output.'], ...
                kpNames{end-1}, kpNames{end});
        end
    end

    kernelStruct.length_scales = kp(1:d)';   % row vector → JSON array
    kernelStruct.alpha         = kp(d + 1);  % AlphaRQ
    kernelStruct.sigma_f       = kp(d + 2);  % SigmaF

    % ------------------------------------------------------------------ %
    %  4. Standardization                                                  %
    % ------------------------------------------------------------------ %
    % Read the authoritative flag from ModelParameters.Standardize.
    % Fall back to checking PredictorLocation if the field is inaccessible.
    try
        standardized = logical(model.ModelParameters.Standardize);
    catch
        warning('exportGPModel:standardizeFallback', ...
            ['Could not read ModelParameters.Standardize; ' ...
             'inferring from PredictorLocation instead.']);
        standardized = ~isempty(model.PredictorLocation);
    end

    % Always export location/scale: use identity values when not standardized
    % so downstream code can apply the same formula unconditionally.
    if standardized
        predLocation = model.PredictorLocation';   % ensure row vector
        predScale    = model.PredictorScale';
    else
        predLocation = zeros(1, d);
        predScale    = ones(1, d);
    end

    % ------------------------------------------------------------------ %
    %  5. Sanity checks on Alpha and ActiveSetVectors                      %
    % ------------------------------------------------------------------ %
    if numel(model.Alpha) ~= n_train
        error('exportGPModel:alphaSizeMismatch', ...
            'Alpha has %d elements but ActiveSetVectors has %d rows.', ...
            numel(model.Alpha), n_train);
    end

    if size(model.ActiveSetVectors, 2) ~= d
        error('exportGPModel:activeSetColMismatch', ...
            'ActiveSetVectors has %d columns but model has %d predictors.', ...
            size(model.ActiveSetVectors, 2), d);
    end

    % ------------------------------------------------------------------ %
    %  6. Compute Cholesky factor of (K + sigma^2 * I)                    %
    % ------------------------------------------------------------------ %
    % ActiveSetVectors is already in standardized space — no re-standardization.
    % We rebuild K here so that downstream inference (Python / JS) only needs
    % a cheap triangular solve for uncertainty, with no refactorisation.
    fprintf('  Computing kernel matrix K (%dx%d)...', n_train, n_train);
    X_std = model.ActiveSetVectors;   % (n_train x d), already standardized

    % ARD Rational Quadratic kernel:
    %   k(xi, xj) = sigma_f^2 * (1 + r^2 / (2*alpha))^(-alpha)
    %   where r^2 = sum_m ((xi_m - xj_m) / sigma_m)^2
    sigma_f  = kernelStruct.sigma_f;
    alpha_rq = kernelStruct.alpha;
    ls       = kernelStruct.length_scales;   % (d,) row vector

    % Scaled inputs: divide each column by its length scale
    X_scaled = X_std ./ ls;   % (n_train x d)

    % Pairwise squared distances in scaled space: (n_train x n_train)
    % Using the identity: ||a-b||^2 = ||a||^2 + ||b||^2 - 2 a.b
    sq_norms = sum(X_scaled.^2, 2);   % (n_train x 1)
    R2 = sq_norms + sq_norms' - 2 * (X_scaled * X_scaled');
    R2 = max(R2, 0);   % clip numerical negatives on the diagonal

    K = sigma_f^2 * (1 + R2 / (2 * alpha_rq)).^(-alpha_rq);
    K = K + model.Sigma^2 * eye(n_train);
    fprintf(' done.\n');

    fprintf('  Computing Cholesky factorisation...');
    [L, flag] = chol(K, 'lower');
    if flag ~= 0
        % K was not positive definite — add a small jitter and retry once
        jitter = 1e-9 * trace(K) / n_train;
        warning('exportGPModel:cholFailed', ...
            ['Cholesky failed (matrix not positive definite). ' ...
             'Retrying with jitter = %.2e.'], jitter);
        [L, flag] = chol(K + jitter * eye(n_train), 'lower');
        if flag ~= 0
            error('exportGPModel:cholFailedFatal', ...
                'Cholesky factorisation failed even with jitter. Cannot export L.');
        end
    end
    fprintf(' done.\n');

    % ------------------------------------------------------------------ %
    %  7. Assemble output struct                                           %
    % ------------------------------------------------------------------ %
    out.kernel              = model.KernelFunction;
    out.basis_function      = model.BasisFunction;
    out.predict_method      = model.PredictMethod;
    out.fit_method          = model.FitMethod;
    out.standardized        = standardized;
    out.n_predictors        = d;
    out.n_train             = n_train;
    out.predictor_names     = model.PredictorNames';
    out.predictor_location  = predLocation;
    out.predictor_scale     = predScale;
    out.beta                = model.Beta';
    out.sigma               = model.Sigma;
    out.kernel_parameters   = kernelStruct;
    out.alpha_vec           = model.Alpha';
    out.y_train             = model.Y';   % (n_train,) response values
    out.active_set_vectors  = model.ActiveSetVectors;
    % Store only the lower triangle of L as a flat row-major array.
    % Element (i,j) with j<=i (0-based) is at index i*(i+1)/2 + j.
    % This halves storage vs a full n x n matrix.
    L_flat = zeros(1, n_train * (n_train + 1) / 2);
    idx = 1;
    for i = 1:n_train
        L_flat(idx:idx+i-1) = L(i, 1:i);
        idx = idx + i;
    end
    out.cholesky_L_flat     = L_flat;

    % ------------------------------------------------------------------ %
    %  8. Save .mat file                                                   %
    % ------------------------------------------------------------------ %
    fprintf('  Saving .mat file...');
    save(outputFilename, '-struct', 'out', '-v7.3');
    fprintf(' done.\n');

    fprintf('exportGPModel: wrote %d predictors, %d training points to:\n  %s\n', ...
        d, n_train, outputFilename);
    fprintf('  Standardization  : %s (from ModelParameters.Standardize)\n', ...
        mat2str(standardized));
    fprintf('  Kernel parameters: %d length scales + AlphaRQ + SigmaF\n', d);
    fprintf('  Cholesky (flat)  : %d elements (lower triangle of %dx%d L)\n', ...
        n_train*(n_train+1)/2, n_train, n_train);
    fprintf('  Run gp_convert.py to produce the .msgpack deployment file.\n');

end
