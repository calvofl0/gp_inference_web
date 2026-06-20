"""
gp_model.py
===========
Load and run inference on a MATLAB RegressionGP model converted to
MessagePack by gp_convert.py.

Supported configuration
-----------------------
  KernelFunction : ARDRationalQuadratic
  BasisFunction  : constant | none
  PredictMethod  : exact

Typical usage
-------------
    from gp_model import GPModel

    gp = GPModel.from_msgpack("gp_model.msgpack")
    y_pred                    = gp.predict(X_new)
    y_pred, y_std             = gp.predict(X_new, return_std=True)
    y_pred, y_lower, y_upper  = gp.predict(X_new, return_intervals=True)

X_new may be a (n_samples, n_predictors) array-like in the original
(un-standardized) units, or a pandas DataFrame with named columns.

Dependencies
------------
  numpy    — always required
  msgpack  — required for loading (pip install msgpack)
  scipy    — required for uncertainty estimation (solve_triangular)
  pandas   — optional; only imported when a DataFrame is passed to predict()

Prediction formula
------------------
Mean:
    ŷ(x*) = h(x*)ᵀ β  +  k(x*, X_train) · alpha_vec

Variance:
    v    = L⁻¹ · k(x*, X_train)ᵀ      (forward substitution, O(n²) per batch)
    Var  = k(x*,x*) + σ²  −  ‖v‖²

where L is the lower Cholesky factor of (K + σ²I), stored as a full
(n_train, n_train) matrix in the .msgpack file.
"""

from __future__ import annotations

import math
import msgpack
import warnings
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, overload

import numpy as np
from numpy.typing import NDArray


# --------------------------------------------------------------------------- #
#  MessagePack array deserialisation                                            #
# --------------------------------------------------------------------------- #

def _unpack_arrays(obj):
    """
    Recursively walk a msgpack-decoded structure and convert any dict with
    '__ndarray__' == True back into a numpy array.
    These are produced by gp_convert.py's _pack_array().
    """
    if isinstance(obj, dict):
        if obj.get('__ndarray__'):
            arr = np.frombuffer(obj['data'], dtype=obj['dtype'])
            return arr.reshape(obj['shape'])
        return {k: _unpack_arrays(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_unpack_arrays(x) for x in obj]
    return obj


# --------------------------------------------------------------------------- #
#  Supported configurations                                                     #
# --------------------------------------------------------------------------- #

SUPPORTED_KERNELS = {"ardrationalquadratic"}
SUPPORTED_BASIS   = {"constant", "none"}
SUPPORTED_PREDICT = {"exact"}


# --------------------------------------------------------------------------- #
#  Model                                                                        #
# --------------------------------------------------------------------------- #

@dataclass
class GPModel:
    """
    Container for all parameters of an exported MATLAB RegressionGP model,
    with methods to reproduce predict() and posterior standard deviations.

    Do not construct directly — use GPModel.from_msgpack().
    """

    # Metadata
    kernel:          str
    basis_function:  str
    predict_method:  str
    fit_method:      str
    standardized:    bool
    n_predictors:    int
    n_train:         int
    predictor_names: list[str]

    # Preprocessing
    predictor_location: NDArray   # (d,)
    predictor_scale:    NDArray   # (d,)

    # Basis / noise
    beta:  NDArray   # (p,) — scalar wrapped in array for 'constant'
    sigma: float     # noise std

    # Kernel hyperparameters (ARD Rational Quadratic)
    length_scales: NDArray   # (d,)  — one per predictor
    sigma_f:       float     # signal standard deviation
    alpha_rq:      float     # scale-mixture parameter

    # Prediction weights and standardized support points
    alpha_vec:          NDArray   # (n_train,)    precomputed (K+σ²I)⁻¹(y-Hβ)
    active_set_vectors: NDArray   # (n_train, d)  already in standardized space

    # Lower Cholesky factor of (K + σ²I), loaded as a full
    # (n_train, n_train) lower-triangular matrix from the .msgpack file.
    cholesky_L: NDArray   # (n_train, n_train)

    # ------------------------------------------------------------------ #
    #  Construction                                                        #
    # ------------------------------------------------------------------ #

    @classmethod
    def from_msgpack(cls, path: str | Path) -> "GPModel":
        """
        Load a GPModel from a .msgpack file produced by gp_convert.py.

        Parameters
        ----------
        path : str or Path
            Path to the .msgpack file.

        Returns
        -------
        GPModel

        Raises
        ------
        ValueError
            If the file contains an unsupported configuration.
        """
        path = Path(path)
        with path.open("rb") as fh:
            data = msgpack.unpackb(fh.read(), raw=False)

        # Deserialise numpy arrays from their packed representation.
        data = _unpack_arrays(data)

        kernel       = data["kernel"].lower()
        basis        = data["basis_function"].lower()
        predict_meth = data["predict_method"].lower()

        # --- Validate configuration ---
        if kernel not in SUPPORTED_KERNELS:
            raise ValueError(
                f"Kernel '{data['kernel']}' is not supported.\n"
                f"Supported: {sorted(SUPPORTED_KERNELS)}"
            )
        if basis not in SUPPORTED_BASIS:
            raise ValueError(
                f"BasisFunction '{data['basis_function']}' is not supported.\n"
                f"Supported: {sorted(SUPPORTED_BASIS)}"
            )
        if predict_meth not in SUPPORTED_PREDICT:
            raise ValueError(
                f"PredictMethod '{data['predict_method']}' is not supported.\n"
                f"Supported: {sorted(SUPPORTED_PREDICT)}\n"
                "Sparse methods (sd, sr, fic, bcd) are not implemented."
            )
        if data.get("fit_method", "exact").lower() != "exact":
            warnings.warn(
                f"Model was fitted with FitMethod='{data['fit_method']}'. "
                "This module assumes exact fitting; predictions may be inaccurate.",
                UserWarning,
                stacklevel=2,
            )
        if "cholesky_L" not in data:
            raise ValueError(
                ".msgpack file is missing 'cholesky_L'. "
                "Re-convert the model with the current gp_convert.py."
            )

        kp      = data["kernel_parameters"]
        n_train = int(data["n_train"])

        obj = cls(
            kernel          = data["kernel"],
            basis_function  = data["basis_function"],
            predict_method  = data["predict_method"],
            fit_method      = data.get("fit_method", "unknown"),
            standardized    = bool(data.get("standardized", False)),
            n_predictors    = int(data["n_predictors"]),
            n_train         = n_train,
            predictor_names = list(data["predictor_names"]),
            predictor_location = np.asarray(data["predictor_location"], dtype=float),
            predictor_scale    = np.asarray(data["predictor_scale"],    dtype=float),
            beta               = np.atleast_1d(np.asarray(data["beta"], dtype=float)),
            sigma              = float(data["sigma"]),
            length_scales      = np.asarray(kp["length_scales"], dtype=float),
            sigma_f            = float(kp["sigma_f"]),
            alpha_rq           = float(kp["alpha"]),
            alpha_vec          = np.asarray(data["alpha_vec"],          dtype=float),
            active_set_vectors = np.asarray(data["active_set_vectors"], dtype=float),
            cholesky_L         = np.asarray(data["cholesky_L"],         dtype=float),
        )

        obj._validate_shapes()
        return obj

    # ------------------------------------------------------------------ #
    #  Internal helpers                                                    #
    # ------------------------------------------------------------------ #

    def _validate_shapes(self) -> None:
        d = self.n_predictors
        n = self.n_train
        errors = []

        if self.predictor_location.shape != (d,):
            errors.append(f"predictor_location shape {self.predictor_location.shape} != ({d},)")
        if self.predictor_scale.shape != (d,):
            errors.append(f"predictor_scale shape {self.predictor_scale.shape} != ({d},)")
        if self.length_scales.shape != (d,):
            errors.append(f"length_scales shape {self.length_scales.shape} != ({d},)")
        if self.alpha_vec.shape != (n,):
            errors.append(f"alpha_vec shape {self.alpha_vec.shape} != ({n},)")
        if self.active_set_vectors.shape != (n, d):
            errors.append(
                f"active_set_vectors shape {self.active_set_vectors.shape} != ({n}, {d})"
            )
        if self.cholesky_L.shape != (n, n):
            errors.append(f"cholesky_L shape {self.cholesky_L.shape} != ({n}, {n})")
        if errors:
            raise ValueError("Shape mismatches in loaded model:\n  " + "\n  ".join(errors))

    def _standardize(self, X: NDArray) -> NDArray:
        return (X - self.predictor_location) / self.predictor_scale

    def _basis(self, X_std: NDArray) -> NDArray:
        """Basis matrix H: (n_samples, p)."""
        n = X_std.shape[0]
        if self.basis_function.lower() == "constant":
            return np.ones((n, 1), dtype=float)
        return np.zeros((n, 0), dtype=float)   # 'none'

    def _kernel(self, X1_std: NDArray, X2_std: NDArray) -> NDArray:
        """
        ARD Rational Quadratic kernel on standardized inputs.

        k(xi, xj) = σ_f² · (1 + r²/(2α))^(−α)
        where  r² = Σ_m (xi_m − xj_m)² / σ_m²

        X1_std : (m, d),  X2_std : (n, d)  →  K : (m, n)
        """
        X1s = X1_std / self.length_scales
        X2s = X2_std / self.length_scales
        diff = X1s[:, np.newaxis, :] - X2s[np.newaxis, :, :]   # (m, n, d)
        r2   = np.sum(diff ** 2, axis=-1)                        # (m, n)
        return self.sigma_f ** 2 * (1.0 + r2 / (2.0 * self.alpha_rq)) ** (-self.alpha_rq)

    def _kernel_diag(self, X_std: NDArray) -> NDArray:
        """Self-covariance k(x, x) = σ_f² for every row (r²=0)."""
        return np.full(X_std.shape[0], self.sigma_f ** 2)

    def _resolve_X(self, X_new: Any) -> NDArray:
        """
        Accept a numpy array-like or a pandas DataFrame; return (n, d) float64.

        DataFrame: columns matched by name to predictor_names, reordered
                   automatically, extra columns silently dropped.
        Array-like: must already have columns in predictor_names order.
        """
        try:
            import pandas as _pd
            is_df = isinstance(X_new, _pd.DataFrame)
        except ImportError:
            is_df = False

        if is_df:
            missing = [name for name in self.predictor_names if name not in X_new.columns]
            if missing:
                raise ValueError(
                    f"DataFrame is missing {len(missing)} expected predictor column(s):\n"
                    f"  {missing}\n"
                    f"Available columns: {list(X_new.columns)}"
                )
            return X_new[self.predictor_names].to_numpy(dtype=float)

        X = np.atleast_2d(np.asarray(X_new, dtype=float))
        if X.ndim != 2 or X.shape[1] != self.n_predictors:
            raise ValueError(
                f"X_new must have shape (n_samples, {self.n_predictors}), "
                f"got {X.shape}.\n"
                f"Tip: pass a pandas DataFrame with named columns to let the "
                f"model match and reorder predictors automatically."
            )
        return X

    # ------------------------------------------------------------------ #
    #  Public API                                                          #
    # ------------------------------------------------------------------ #

    @overload
    def predict(
        self, X_new: Any, *, return_std: Literal[False] = ...,
        return_intervals: Literal[False] = ..., coverage: float = ...,
    ) -> NDArray: ...

    @overload
    def predict(
        self, X_new: Any, *, return_std: Literal[True],
        return_intervals: Literal[False] = ..., coverage: float = ...,
    ) -> tuple[NDArray, NDArray]: ...

    @overload
    def predict(
        self, X_new: Any, *, return_std: bool = ...,
        return_intervals: Literal[True], coverage: float = ...,
    ) -> tuple[NDArray, NDArray, NDArray]: ...

    def predict(
        self,
        X_new: Any,
        *,
        return_std: bool = False,
        return_intervals: bool = False,
        coverage: float = 0.95,
    ) -> NDArray | tuple[NDArray, NDArray] | tuple[NDArray, NDArray, NDArray]:
        """
        Compute posterior mean predictions, and optionally posterior standard
        deviations or prediction intervals.

        Reproduces MATLAB's RegressionGP.predict / predictFcn.

        Parameters
        ----------
        X_new : array-like of shape (n_samples, n_predictors), or DataFrame
            New input points in the original (un-standardized) units.

            * **Array-like**: columns must be in the same order as
              ``self.predictor_names``.
            * **pandas DataFrame**: columns are matched by name and reordered
              automatically; extra columns are ignored.

        return_std : bool, default False
            If True, also return the posterior standard deviation at each
            point (includes noise variance, matching MATLAB's ysd output).
        return_intervals : bool, default False
            If True, return (y_pred, y_lower, y_upper) prediction interval
            bounds.
        coverage : float, default 0.95
            Nominal coverage for prediction intervals (e.g. 0.95 → 95 %).

        Returns
        -------
        y_pred : ndarray, shape (n_samples,)
        y_std  : ndarray, shape (n_samples,)              [return_std only]
        y_lower, y_upper : ndarray, shape (n_samples,)    [return_intervals only]

        Notes
        -----
        Uncertainty estimation requires scipy (solve_triangular).
        """
        X_new = self._resolve_X(X_new)

        # X_new is raw → standardize.
        # active_set_vectors is already in standardized space (stored so by MATLAB).
        X_new_std = self._standardize(X_new)

        K_star = self._kernel(X_new_std, self.active_set_vectors)   # (m, n_train)
        H_new  = self._basis(X_new_std)                             # (m, p)

        # Posterior mean: h(x*)ᵀ β  +  k(x*, X_train) · alpha_vec
        y_pred = H_new @ self.beta + K_star @ self.alpha_vec        # (m,)

        if not return_std and not return_intervals:
            return y_pred

        # Posterior variance: k(x*,x*) + σ²  −  ‖v‖²
        # where v = L⁻¹ k(x*, X_train)ᵀ, solved via forward substitution.
        # scipy.linalg.solve_triangular uses LAPACK dtrtrs — O(n²) per column.
        try:
            from scipy.linalg import solve_triangular
        except ImportError as exc:
            raise ImportError(
                "scipy is required for uncertainty estimation. "
                "Install it with:  pip install scipy"
            ) from exc

        v     = solve_triangular(self.cholesky_L, K_star.T,
                                 lower=True, check_finite=False)     # (n_train, m)
        var   = self._kernel_diag(X_new_std) + self.sigma ** 2 \
                - np.sum(v ** 2, axis=0)                             # (m,)
        var   = np.maximum(var, 0.0)   # clip numerical noise
        y_std = np.sqrt(var)

        if return_intervals:
            z = _normal_quantile((1.0 + coverage) / 2.0)
            return y_pred, y_pred - z * y_std, y_pred + z * y_std

        return y_pred, y_std

    def predict_std(self, X_new: Any) -> tuple[NDArray, NDArray]:
        """Convenience wrapper: returns (y_pred, y_std)."""
        return self.predict(X_new, return_std=True)   # type: ignore[return-value]

    def predict_intervals(
        self, X_new: Any, coverage: float = 0.95
    ) -> tuple[NDArray, NDArray, NDArray]:
        """Convenience wrapper: returns (y_pred, y_lower, y_upper)."""
        return self.predict(   # type: ignore[return-value]
            X_new, return_intervals=True, coverage=coverage
        )

    def __repr__(self) -> str:
        return (
            f"GPModel("
            f"kernel={self.kernel!r}, "
            f"basis={self.basis_function!r}, "
            f"n_predictors={self.n_predictors}, "
            f"n_train={self.n_train}, "
            f"standardized={self.standardized}"
            f")"
        )


# --------------------------------------------------------------------------- #
#  Normal quantile (pure Python, no scipy required)                             #
# --------------------------------------------------------------------------- #

def _normal_quantile(p: float) -> float:
    """
    Inverse normal CDF via the rational approximation of Beasley & Springer
    (1977), accurate to ~5e-4.  Sufficient for 95% interval computation.
    """
    assert 0.0 < p < 1.0, "p must be in (0, 1)"
    if p < 0.5:
        sign, p = -1.0, 1.0 - p
    else:
        sign = 1.0
    t = math.sqrt(-2.0 * math.log(1.0 - p))
    c = (2.515517, 0.802853, 0.010328)
    d = (1.432788, 0.189269, 0.001308)
    num = c[0] + c[1] * t + c[2] * t ** 2
    den = 1.0 + d[0] * t + d[1] * t ** 2 + d[2] * t ** 3
    return sign * (t - num / den)
