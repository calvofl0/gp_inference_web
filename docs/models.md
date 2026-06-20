# Model Files

## Format

Model files use the [MessagePack](https://msgpack.org) binary format.
The `.msgpack` file is the single source of truth for all model data —
the manifest is informative only.

### Fields

| Field | Type | Description |
|---|---|---|
| `response_name` | string | Name of the predicted quantity |
| `response_description` | string | Description for tooltip (may be empty) |
| `kernel` | string | Kernel function name (e.g. `ARDRationalQuadratic`) |
| `basis_function` | string | Basis function (`constant` or `none`) |
| `predict_method` | string | Prediction method (`exact`) |
| `fit_method` | string | Fitting method (`exact`) |
| `standardized` | bool | Whether inputs were standardized during training |
| `n_predictors` | int | Number of input predictors (d) |
| `n_train` | int | Number of training points (n) |
| `predictor_names` | string[d] | Display names for each predictor |
| `predictor_descriptions` | string[d] | Tooltip texts (may contain empty strings) |
| `predictor_location` | float64[d] | Standardization means |
| `predictor_scale` | float64[d] | Standardization standard deviations |
| `beta` | float64[p] | Basis function coefficients (p=1 for constant) |
| `sigma` | float64 | Noise standard deviation |
| `kernel_parameters.length_scales` | float64[d] | ARD length scales |
| `kernel_parameters.sigma_f` | float64 | Signal standard deviation |
| `kernel_parameters.alpha` | float64 | Scale-mixture parameter (AlphaRQ) |
| `alpha_vec` | float64[n] | Precomputed prediction weights |
| `active_set_vectors` | float64[n×d] | Training X in standardized space |
| `cholesky_L` | float64[n×n] | Lower Cholesky factor of (K + σ²I) |

### Array encoding

Numeric arrays are packed as MessagePack maps:

```json
{
  "__ndarray__": true,
  "dtype": "float64",
  "shape": [439, 32],
  "data": "<raw bytes as Uint8Array>"
}
```

The `data` field contains the raw IEEE 754 float64 bytes in row-major
(C) order. Reconstruct with `new Float64Array(data.buffer)` in JS or
`np.frombuffer(data, dtype='float64').reshape(shape)` in Python.

## Prediction formula

**Mean:**
```
x_std  = (x_raw - predictor_location) / predictor_scale
k_star = σ_f² · (1 + r²/(2α))^(−α)    where r²_m = (x_std_m − X_train_m)² / σ_m²
y_pred = beta + k_star · alpha_vec
```

**Variance (for confidence intervals):**
```
v      = L⁻¹ · k_star^T        (forward substitution)
var    = σ_f² + σ² − ‖v‖²
y_std  = sqrt(max(var, 0))
```

Note: `active_set_vectors` (X_train) is already in standardized space.
Do **not** re-apply standardization to it.

## File sizes

File size is dominated by the Cholesky matrix (O(n²)):

| n | Cholesky | Total (approx) |
|---|---|---|
| 330 (women) | ~870 KB | ~940 KB |
| 439 (men) | ~1.5 MB | ~1.6 MB |

Light models have fewer predictor columns in `active_set_vectors` but the
same Cholesky size (n is unchanged), so the size difference is small.

## Manifest

`models/manifest.json` lists all available models for the UI dropdown.
It is generated and updated by `gp_convert.py --manifest`.

```json
{
  "models": [
    {
      "id":            "hbmass_men",
      "label":         "Haemoglobin mass",
      "response_name": "Haemoglobin mass",
      "file":          "hbmass_men.msgpack",
      "sha256":        "a3f2c1..."
    }
  ]
}
```

The JS loader reads `file` and `sha256`. The `label` and `response_name`
fields are used only to populate the dropdown before the model is loaded.

## Caching

- `manifest.json` is served with `Cache-Control: no-cache` — the browser
  always revalidates it to detect updated models.
- `.msgpack` files are served with `Cache-Control: max-age=604800` (7 days)
  and an ETag — cached for up to a week, revalidated after that.
- The JS loader stores the SHA-256 of each loaded model in `localStorage`.
  On next load, if the manifest SHA-256 differs from the stored value, the
  cached model file is discarded and re-fetched.

## Privacy

The `active_set_vectors` field contains the standardized training X values.
Combined with `predictor_location` and `predictor_scale` (also in the file),
the original predictor values for every training individual can be recovered.

**Current situation**: the training data is publicly available on GitHub,
so this is not a concern at present.

**Future mitigation**: if the training data becomes private, retraining with
sparse GP inducing points (`FitMethod='sr'` in MATLAB) will replace real
training individuals with synthetic support points in `active_set_vectors`,
eliminating the individual-level data exposure. The rest of the pipeline
(export, conversion, JS inference) requires no changes.
