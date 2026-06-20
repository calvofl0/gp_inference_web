# Script Reference

## exportGPModel.m

MATLAB function. Exports a trained `RegressionGP` model to a `.mat` v7.3
(HDF5) file suitable for conversion by `gp_convert.py`.

### Usage

```matlab
exportGPModel(model, outputFilename)
```

### Arguments

| Argument | Description |
|---|---|
| `model` | `RegressionGP` object returned by `fitrgp()` |
| `outputFilename` | Path for the output `.mat` file |

### Behaviour

- Validates kernel, basis function, and predict method against supported
  configurations (hard error if unsupported)
- Reads `Standardize` from `model.ModelParameters.Standardize`
  (authoritative), falls back to checking `PredictorLocation` if inaccessible
- Computes the kernel matrix `K` from `ActiveSetVectors` using the
  ARD Rational Quadratic formula, adds `σ²I`, and Cholesky-factorises
- Stores only the lower triangle of `L` as a flat row-major array
  (`cholesky_L_flat`, length `n*(n+1)/2`), halving storage vs full matrix
- Retries Cholesky with a small jitter if `K` is not positive definite
- Prints progress and a summary on completion

### Example

```matlab
exportGPModel(trainedModel.RegressionGP, 'models/hbmass_men.mat')
```

---

## gp_convert.py

Python script. Converts a `.mat` file from `exportGPModel.m` to a
`.msgpack` deployment file, optionally applying predictor configuration
and updating a manifest.

### Usage

```
python scripts/gp_convert.py input.mat output.msgpack
    [--config config.yaml]
    [--response-name NAME]
    [--response-description DESC]
    [--manifest manifest.json]
```

### Arguments

| Argument | Required | Description |
|---|---|---|
| `input.mat` | yes | `.mat` file from `exportGPModel.m` |
| `output.msgpack` | yes | Output `.msgpack` file path |
| `--config` | no | YAML config file for predictor renaming/removal and response metadata |
| `--response-name` | no | Response variable name (overrides YAML and `.mat`) |
| `--response-description` | no | Response variable description (overrides YAML) |
| `--manifest` | no | Path to `manifest.json` to create or update |

### Response metadata resolution

`response_name` is **mandatory** and is resolved in this order (first found wins):

1. `--response-name` CLI argument
2. `response.name` in the YAML config file
3. `model.ResponseName` from the `.mat` file

`response_description` is optional and resolved in the same order.

### Config file format (YAML)

```yaml
keep_missing: true    # keep predictors not listed (default: true)

response:
  name: Haemoglobin mass
  description: Total haemoglobin mass (g)

predictors:
  Age:
    description: Age of the subject (years)
  Height_cm:             # kept, not renamed, no description
  PLT_103_uL:
    rename: "PLT_10^3_uL"
    description: Platelet count (10³/µL)
```

When `keep_missing: false`, any predictor not listed is removed. The kernel
matrix `K` and Cholesky factor `L` are recomputed for the reduced predictor
set. A warning is printed for any removed predictor with effective length
scale < 10 (potentially impactful).

### Manifest format

The manifest (`manifest.json`) is a JSON file listing all converted models.
It is informative only — the `.msgpack` file is the single source of truth.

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

### Dependencies

```bash
pip install h5py msgpack numpy          # always required
pip install pyyaml                      # required when --config is used
```

### Examples

```bash
# Minimal: no config, response name from .mat file
python scripts/gp_convert.py models/hbmass_men.mat models/hbmass_men.msgpack

# Full: config with response metadata, update manifest
python scripts/gp_convert.py models/hbmass_men.mat models/hbmass_men.msgpack \
    --config config/hbmass_men_selected.yaml \
    --manifest models/manifest.json

# Override response name via CLI (takes precedence over YAML)
python scripts/gp_convert.py models/hbmass_men.mat models/hbmass_men.msgpack \
    --config config/predictors.yaml \
    --response-name "Haemoglobin mass" \
    --response-description "Total haemoglobin mass (g)" \
    --manifest models/manifest.json
```

---

## gp_model.py

Python module. Loads a `.msgpack` model file and runs inference. Intended
for validation and testing — the production inference runs in the browser.

### Usage

```python
from scripts.gp_model import GPModel

gp = GPModel.from_msgpack("models/hbmass_men.msgpack")

# Mean prediction only (numpy only, no scipy)
y_pred = gp.predict(X_new)

# With posterior standard deviation (requires scipy)
y_pred, y_std = gp.predict(X_new, return_std=True)

# With prediction interval
y_pred, y_lower, y_upper = gp.predict(X_new, return_intervals=True, coverage=0.95)
```

`X_new` can be a numpy array of shape `(n_samples, n_predictors)` with
columns in `predictor_names` order, or a pandas `DataFrame` with named
columns (matched and reordered automatically).

### Dependencies

```bash
pip install numpy msgpack           # always required
pip install scipy                   # required for return_std / return_intervals
pip install pandas                  # optional, for DataFrame input
```
