// GP Inference Engine - Pure mathematical functions for Gaussian Process predictions

/**
 * Standardize input data using location and scale parameters
 * @param {Float64Array} x - Raw input values
 * @param {Float64Array} location - Location parameters (mean)
 * @param {Float64Array} scale - Scale parameters (std dev)
 * @returns {Float64Array} Standardized values
 */
export function standardize(x, location, scale) {
  const out = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) {
    out[i] = (x[i] - location[i]) / scale[i];
  }
  return out;
}

/**
 * Compute ARD Rational Quadratic kernel row - one point vs all training points
 * @param {Float64Array} xStd - Standardized input point [d]
 * @param {Object} asv - Active set vectors {flat: Float64Array [n*d], shape: [n, d]}
 * @param {Float64Array} lengthScales - Length scales for each dimension [d]
 * @param {number} sigmaF - Signal standard deviation
 * @param {number} alphaRQ - Scale-mixture parameter (alpha)
 * @returns {Float64Array} Kernel values [n]
 */
export function kernelRow(xStd, asv, lengthScales, sigmaF, alphaRQ) {
  const [n, d] = asv.shape;
  const row = new Float64Array(n);
  const sf2 = sigmaF * sigmaF;

  for (let i = 0; i < n; i++) {
    let r2 = 0;
    for (let m = 0; m < d; m++) {
      const diff = xStd[m] - asv.flat[i * d + m];
      const dl = diff / lengthScales[m];
      r2 += dl * dl;
    }
    row[i] = sf2 * Math.pow(1.0 + r2 / (2.0 * alphaRQ), -alphaRQ);
  }
  return row;
}

/**
 * Forward substitution - solve L v = kstar where L is lower triangular
 * @param {Object} L - Lower triangular Cholesky matrix {flat: Float64Array [n*n], shape: [n, n]}
 * @param {Float64Array} kstar - Kernel vector [n]
 * @returns {Float64Array} Solution vector v = L⁻¹ kstar
 */
export function forwardSubstitution(L, kstar) {
  const n = L.shape[0];
  const v = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    let sum = kstar[i];
    for (let j = 0; j < i; j++) {
      sum -= L.flat[i * n + j] * v[j];
    }
    v[i] = sum / L.flat[i * n + i];
  }
  return v;
}

/**
 * Predict posterior mean at a new input point
 * @param {Object} model - GP model object
 * @param {Float64Array} xRaw - Raw input values
 * @returns {number} Predicted mean
 */
export function predictMean(model, xRaw) {
  console.log('[DEBUG] predictMean called');
  console.log('[DEBUG] model.beta:', model.beta);
  console.log('[DEBUG] model.beta type:', typeof model.beta);
  console.log('[DEBUG] model.alpha_vec:', model.alpha_vec);

  const xStd = standardize(
    xRaw,
    model.predictor_location.flat,
    model.predictor_scale.flat
  );
  const kstar = kernelRow(
    xStd,
    model.active_set_vectors,
    model.kernel_parameters.length_scales.flat,
    model.kernel_parameters.sigma_f,
    model.kernel_parameters.alpha
  );
  const alpha = model.alpha_vec.flat;

  // Handle beta - it might be a scalar or an array
  let betaValue;
  if (model.beta && model.beta.flat) {
    betaValue = model.beta.flat[0];
  } else if (typeof model.beta === 'number') {
    betaValue = model.beta;
  } else if (Array.isArray(model.beta)) {
    betaValue = model.beta[0];
  } else {
    console.error('[DEBUG] Unexpected beta format:', model.beta);
    betaValue = 0;
  }

  console.log('[DEBUG] betaValue:', betaValue);

  let mean = betaValue; // constant basis
  for (let i = 0; i < alpha.length; i++) {
    mean += kstar[i] * alpha[i];
  }
  return mean;
}

/**
 * Predict posterior standard deviation at a new input point
 * @param {Object} model - GP model object
 * @param {Float64Array} xRaw - Raw input values
 * @returns {number} Predicted standard deviation
 */
export function predictStd(model, xRaw) {
  const xStd = standardize(
    xRaw,
    model.predictor_location.flat,
    model.predictor_scale.flat
  );
  const kstar = kernelRow(
    xStd,
    model.active_set_vectors,
    model.kernel_parameters.length_scales.flat,
    model.kernel_parameters.sigma_f,
    model.kernel_parameters.alpha
  );
  const v = forwardSubstitution(model.cholesky_L, kstar);
  const sigmaF = model.kernel_parameters.sigma_f;
  const sigma = model.sigma;
  let vv = 0;
  for (let i = 0; i < v.length; i++) {
    vv += v[i] * v[i];
  }
  return Math.sqrt(Math.max(sigmaF * sigmaF + sigma * sigma - vv, 0));
}

/**
 * Normal distribution quantile function (inverse CDF)
 * Uses Beasley-Springer-Moro algorithm
 * @param {number} p - Probability (0 < p < 1)
 * @returns {number} Z-score
 */
export function normalQuantile(p) {
  if (p < 0.5) return -normalQuantile(1 - p);
  const t = Math.sqrt(-2 * Math.log(1 - p));
  const num = 2.515517 + 0.802853 * t + 0.010328 * t * t;
  const den = 1 + 1.432788 * t + 0.189269 * t * t + 0.001308 * t * t * t;
  return t - num / den;
}

/**
 * Compute confidence interval half-width
 * @param {Object} model - GP model object
 * @param {Float64Array} xRaw - Raw input values
 * @param {number} coverage - Coverage probability (0-1, e.g., 0.95 for 95%)
 * @returns {number} Half-width of the confidence interval
 */
export function confidenceHalfWidth(model, xRaw, coverage) {
  if (coverage <= 0) return 0;
  return normalQuantile((1 + coverage) / 2) * predictStd(model, xRaw);
}
