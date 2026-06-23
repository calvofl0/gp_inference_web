# GP Inference — Haemoglobin Mass and Plasma Volume Prediction

A client-side web tool for predicting haemoglobin mass (HbMass) and plasma
volume (PV) from blood analysis parameters, using Gaussian Process Regression
models trained in MATLAB.

## Using the web tool

Open `index.html` in a browser (or the deployed URL).

1. **Select a model** from the dropdown — choose the appropriate combination
   of quantity (HbMass or PV) and sex (Men or Women), or load a custom
   `.msgpack` model file from your local filesystem.
2. **Set the confidence interval** (0–100%). Set to 0 to show only the
   predicted value; any other value shows `predicted ± half-width (XX% CI)`.
3. **Fill in the predictor values**. Hover over the `ⓘ` icon next to each
   field for a description of the variable. You can also paste data directly
   from the clipboard — see below.
4. **Click Predict**. The result appears below the form.

### Pasting from clipboard

The tool accepts two clipboard formats:

- **Values only** — a single row of tab- or comma-separated numbers, in the
  same order as the form fields.
- **Header + data** — two rows (header then data), tab- or comma-separated.
  The header tokens are matched against field names by substring; unmatched
  columns are ignored. At least one column must match.

When the clipboard contains usable data, a **Paste from clipboard** button
appears. Clicking it fills the matched fields.

### Custom model files

Select **Custom** in the model dropdown to load a `.msgpack` file from your
local filesystem. The file is read directly in the browser and is never
uploaded anywhere.

## Data protection

All computation runs entirely in your browser. Your input data never leaves
your device and is never sent to any server. See the data protection notice
in the tool for full details.

**Note for developers:** The `.msgpack` model files contain statistical
parameters derived from training data, including standardized training set
vectors (`active_set_vectors`). When training data is not publicly available,
consult your institution's data protection policies before deploying models
trained on sensitive data. Future mitigation: use sparse GP with synthetic
inducing points (`FitMethod='sr'` in MATLAB).

## Deployment

See [docs/pipeline.md](docs/pipeline.md) for the full conversion pipeline,
and [docs/scripts.md](docs/scripts.md) for script reference documentation.

To deploy with Docker/Podman:

```bash
podman build -t gp-inference .
podman run -p 8080:80 gp-inference
```

Then open `http://localhost:8080`.

## Repository layout

```
scripts/          Offline pipeline: MATLAB export and Python conversion
config/           YAML configuration files for predictor selection and metadata
models/           Compiled .msgpack model files and manifest.json
css/              Stylesheets
js/               JavaScript modules
docs/             Documentation
index.html        Web application entry point
Containerfile     Container build file (Alpine + nginx)
nginx.conf        nginx configuration
```
