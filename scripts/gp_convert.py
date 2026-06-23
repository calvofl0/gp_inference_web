#!/usr/bin/env python3
"""
gp_convert.py
=============
Convert a GP model exported by exportGPModel.m (.mat) to MessagePack (.msgpack)
for deployment in Python or JavaScript.

Usage
-----
    python gp_convert.py input.mat output.msgpack
                         [--config config.yaml]
                         [--response-name NAME] [--response-description DESC]
                         [--manifest manifest.json]

    # Without config: convert as-is
    python gp_convert.py hbmass_men.mat hbmass_men.msgpack

    # With config: rename/remove predictors and set response metadata
    python gp_convert.py hbmass_men.mat hbmass_men.msgpack \\
        --config config/hbmass_men_selected.yaml \\
        --response-name "Haemoglobin mass" \\
        --response-description "Total haemoglobin mass (g)" \\
        --manifest models/manifest.json

Response metadata resolution order (highest priority first)
-----------------------------------------------------------
    1. CLI --response-name / --response-description
    2. YAML config top-level 'response' key
    3. model.ResponseName from the .mat file (name only, no description)

response_name is mandatory; conversion fails if none of the above provides it.
response_description is optional.

Config file format (YAML)
-------------------------
    keep_missing: true        # keep predictors not listed (default: true)

    response:
      name: Haemoglobin mass
      description: Total haemoglobin mass (g)

    predictors:
      Age:
        description: Age of the subject (years)
      Height_cm:
      PLT_103_uL:
        rename: "PLT_10^3_uL"
        description: Platelet count (10³/µL)

Manifest
--------
When --manifest is given, gp_convert.py updates (or creates) a JSON file
listing all converted models.  Each entry contains:
    id            stem of the output .msgpack filename
    label         response_name (informative, not authoritative)
    response_name response_name (informative, not authoritative)
    file          filename of the .msgpack (with content hash)
    sha256        SHA-256 hash of the .msgpack file

The .msgpack file is the single source of truth; the manifest is a directory
for populating the UI dropdown before the model is loaded.

Caching
-------
The output filename should embed a content hash for cache invalidation, e.g.:
    hbmass_men_a3f2c1.msgpack
gp_convert.py does not rename the file automatically — the caller controls
the filename.  The sha256 field in the manifest enables the JS loader to
verify integrity and detect stale cache entries.

Dependencies
------------
    pip install h5py msgpack numpy          # always needed
    pip install pyyaml                      # only needed when config is passed
    pip install scipy                       # only needed for uncertainty in gp_model.py

Privacy note
------------
The .msgpack file contains active_set_vectors, which are the standardized
training X values.  Combined with predictor_location and predictor_scale
(also in the file), the original predictor values for every training
individual can be recovered.  When the training data is not public, consider
using sparse GP inducing points (FitMethod='sr' in MATLAB) so that
active_set_vectors contains synthetic points rather than real individuals.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import h5py
import msgpack


# --------------------------------------------------------------------------- #
#  .mat loading helpers                                                         #
# --------------------------------------------------------------------------- #

def _load_mat(path: Path) -> dict:
    """
    Load a .mat v7.3 (HDF5) file saved by exportGPModel.m and return a
    clean dict.  Handles MATLAB struct → nested dict, cell arrays → lists,
    and scalar unwrapping throughout.
    """
    with h5py.File(str(path), 'r') as f:
        data = _clean_h5(f)
    return data


def _clean_h5(obj) -> dict | list | np.ndarray | float | int | bool | str:
    """
    Recursively convert an h5py Group/Dataset to plain Python/numpy types.

    MATLAB HDF5 layout quirks handled here:
    - Structs        → h5py.Group   → dict
    - Numeric arrays → h5py.Dataset → numpy array (transposed: MATLAB is
                       column-major, HDF5 stored transposed vs numpy)
    - Scalars        → 0-d datasets → Python scalar
    - Strings        → bytes or uint16 arrays (MATLAB encodes as UTF-16)
    - Cell arrays    → h5py.Group with keys '0','1',... or object refs
    """
    if isinstance(obj, h5py.Group):
        keys = list(obj.keys())
        if keys and all(k.isdigit() for k in keys):
            return [_clean_h5(obj[k]) for k in sorted(keys, key=int)]
        return {k: _clean_h5(obj[k]) for k in keys}

    if isinstance(obj, h5py.Dataset):
        data = obj[()]

        if data.ndim == 0:
            v = data.item()
            if isinstance(v, bytes):
                return v.decode('utf-8')
            return v

        if data.dtype.kind == 'u' and data.dtype.itemsize == 2:
            return ''.join(chr(c) for c in data.ravel())

        if data.dtype.kind == 'S':
            if data.size == 1:
                v = data.flat[0]
                return v.decode('utf-8') if isinstance(v, bytes) else str(v)
            return [v.decode('utf-8') if isinstance(v, bytes) else str(v)
                    for v in data.ravel()]

        if h5py.check_ref_dtype(data.dtype) or data.dtype.kind == 'O':
            return [_clean_h5(obj.file[ref]) for ref in data.ravel()]

        arr = data.T if data.ndim > 1 else data
        if arr.size == 1:
            return float(arr.flat[0])
        if arr.ndim == 2 and arr.shape[0] == 1:
            arr = arr.ravel()
        return arr.astype(np.float64)

    return obj


# --------------------------------------------------------------------------- #
#  Config loading                                                               #
# --------------------------------------------------------------------------- #

def _load_config(path: Path) -> tuple[dict, bool, dict]:
    """
    Load a YAML config file.

    Returns (predictor_config, keep_missing, response_meta) where:
      predictor_config  maps original_name → {'rename', 'description'}
      keep_missing      whether unlisted predictors are kept (default True)
      response_meta     dict with optional 'name' and 'description' keys
    """
    try:
        import yaml
    except ImportError as exc:
        raise ImportError(
            "pyyaml is required when a config file is provided.\n"
            "Install it with:  pip install pyyaml"
        ) from exc

    with path.open('r', encoding='utf-8') as fh:
        raw = yaml.safe_load(fh)

    if not isinstance(raw, dict) or 'predictors' not in raw:
        raise ValueError(
            f"Config file {path} must have a top-level 'predictors' key."
        )

    keep_missing  = bool(raw.get('keep_missing', True))
    response_meta = {}

    if 'response' in raw:
        r = raw['response'] or {}
        if not isinstance(r, dict):
            raise ValueError(
                f"'response' in {path} must be a mapping with optional "
                f"'name' and 'description' keys."
            )
        if 'name' in r:
            response_meta['name'] = str(r['name'])
        if 'description' in r:
            response_meta['description'] = str(r['description'])

    predictors = raw['predictors'] or {}
    if not isinstance(predictors, dict):
        raise ValueError(
            f"'predictors' in {path} must be a mapping of name → options."
        )

    result = {}
    for name, opts in predictors.items():
        if opts is None:
            result[name] = {'rename': None, 'description': None}
        elif isinstance(opts, dict):
            result[name] = {
                'rename':      opts.get('rename', None),
                'description': opts.get('description', None),
            }
        else:
            raise ValueError(
                f"Unexpected value for predictor '{name}' in config: {opts!r}\n"
                "Expected a mapping with optional 'rename'/'description' keys, "
                "or nothing."
            )

    return result, keep_missing, response_meta


# --------------------------------------------------------------------------- #
#  Response metadata resolution                                                 #
# --------------------------------------------------------------------------- #

def _resolve_response_meta(
    mat_data:    dict,
    yaml_meta:   dict,
    cli_name:    str | None,
    cli_desc:    str | None,
) -> tuple[str, str]:
    """
    Resolve response_name and response_description from three sources,
    highest priority first:
      1. CLI arguments (--response-name, --response-description)
      2. YAML config 'response' section
      3. model.ResponseName from the .mat file (name only)

    Raises ValueError if response_name cannot be determined from any source.
    """
    # Name
    name = (
        cli_name
        or yaml_meta.get('name')
        or mat_data.get('ResponseName')   # exported by MATLAB if present
        or None
    )
    if not name:
        raise ValueError(
            "response_name could not be determined.\n"
            "Provide it via --response-name, the YAML 'response.name' field,\n"
            "or ensure model.ResponseName is set in MATLAB before exporting."
        )

    # Description (optional)
    desc = (
        cli_desc
        or yaml_meta.get('description')
        or ''
    )

    return str(name), str(desc)


# --------------------------------------------------------------------------- #
#  Predictor filtering and renaming                                             #
# --------------------------------------------------------------------------- #

IMPACT_THRESHOLD = 10.0


def _apply_config(data: dict, config: dict, keep_missing: bool) -> dict:
    """
    Apply predictor renaming and removal according to the config.

    - Predictors in config but not in model → hard error.
    - Predictors in model but not in config → kept as-is if keep_missing=True,
                                              removed (with warning) if False.
    - Predictors in model and in config     → kept, optionally renamed.
    - Any removed predictor with effective length scale < IMPACT_THRESHOLD
      → warning about potential prediction impact.

    When predictors are removed, K and L are recomputed from the reduced
    active_set_vectors and length_scales.
    """
    names         = list(data['predictor_names'])
    length_scales = np.asarray(data['kernel_parameters']['length_scales'])
    pred_scale    = np.asarray(data['predictor_scale'])
    effective_ls  = length_scales / pred_scale

    unknown = [n for n in config if n not in names]
    if unknown:
        raise ValueError(
            f"Config lists predictor(s) not found in the model: {unknown}\n"
            f"Available predictors: {names}"
        )

    if keep_missing:
        kept    = names
        removed = []
        config  = {**{n: {'rename': None, 'description': None}
                      for n in names if n not in config},
                   **config}
    else:
        kept    = [n for n in names if n in config]
        removed = [n for n in names if n not in config]

    if not kept:
        raise ValueError("Config would remove all predictors — nothing to keep.")

    print(f"  Predictor filtering: keeping {len(kept)}/{len(names)} predictors.")
    if removed:
        print(f"  Removed predictors:")
        for name in removed:
            idx    = names.index(name)
            eff    = effective_ls[idx]
            impact = ("*** POTENTIALLY IMPACTFUL ***"
                      if eff < IMPACT_THRESHOLD else "low impact")
            print(f"    - {name:30s}  effective_ls={eff:.3f}  [{impact}]")

    new_names        = []
    new_descriptions = []
    for name in kept:
        rename = config[name]['rename']
        desc   = config[name].get('description', None)
        new_names.append(rename if rename else name)
        new_descriptions.append(desc if desc else '')
        if rename:
            print(f"  Renamed: {name!r} → {rename!r}")

    keep_idx           = np.array([names.index(n) for n in kept])
    new_length_scales  = length_scales[keep_idx]
    new_pred_location  = np.asarray(data['predictor_location'])[keep_idx]
    new_pred_scale     = pred_scale[keep_idx]
    new_active_set     = np.asarray(data['active_set_vectors'])[:, keep_idx]

    if removed:
        print(f"  Recomputing kernel matrix, Cholesky and alpha_vec for reduced predictor set ...")
        sigma_f  = float(data['kernel_parameters']['sigma_f'])
        alpha_rq = float(data['kernel_parameters']['alpha'])
        sigma    = float(data['sigma'])
        beta     = np.atleast_1d(np.asarray(data['beta'], dtype=float))
        n        = int(data['n_train'])

        # Recompute K from reduced active_set_vectors and length_scales
        X        = new_active_set
        X_scaled = X / new_length_scales
        sq_norms = np.sum(X_scaled ** 2, axis=1, keepdims=True)
        R2       = sq_norms + sq_norms.T - 2.0 * (X_scaled @ X_scaled.T)
        R2       = np.maximum(R2, 0.0)
        K        = sigma_f ** 2 * (1.0 + R2 / (2.0 * alpha_rq)) ** (-alpha_rq)
        K_noise  = K + sigma ** 2 * np.eye(n)
        L        = np.linalg.cholesky(K_noise)

        # Recompute alpha_vec = (K + sigma^2 I)^{-1} (y - H beta)
        # y_train must be present in the exported .mat file.
        if 'y_train' not in data:
            raise ValueError(
                "Cannot recompute alpha_vec: 'y_train' is missing from the .mat file.\n"
                "Re-export with the current exportGPModel.m which includes model.Y."
            )
        y        = np.asarray(data['y_train'], dtype=float).ravel()   # (n,)
        # Constant basis: H = ones(n, 1), so H @ beta = beta[0]
        residual = y - beta[0]                                         # (n,)
        # Solve (K + sigma^2 I) alpha = residual via Cholesky
        from scipy.linalg import cho_solve
        new_alpha_vec = cho_solve((L, True), residual)                 # (n,)
        print(f"  Cholesky and alpha_vec recomputed ({n}×{n}).")
    else:
        L             = data['cholesky_L']
        new_alpha_vec = np.asarray(data['alpha_vec'], dtype=float)

    out = dict(data)
    out['predictor_names']                    = new_names
    out['predictor_descriptions']             = new_descriptions
    out['n_predictors']                       = len(kept)
    out['predictor_location']                 = new_pred_location
    out['predictor_scale']                    = new_pred_scale
    out['active_set_vectors']                 = new_active_set
    out['alpha_vec']                          = new_alpha_vec
    out['kernel_parameters']                  = dict(data['kernel_parameters'])
    out['kernel_parameters']['length_scales'] = new_length_scales
    out['cholesky_L']                         = L

    return out


# --------------------------------------------------------------------------- #
#  Cholesky reconstruction                                                      #
# --------------------------------------------------------------------------- #

def _reconstruct_L(L_flat: np.ndarray, n: int) -> np.ndarray:
    """
    Reconstruct the full (n, n) lower-triangular L from the flat array.
    Element (i,j) with j<=i (0-based) is at index i*(i+1)/2 + j.
    """
    expected = n * (n + 1) // 2
    if len(L_flat) != expected:
        raise ValueError(
            f"cholesky_L_flat has {len(L_flat)} elements but expected "
            f"{expected} for n_train={n}."
        )
    L = np.zeros((n, n), dtype=np.float64)
    idx = 0
    for i in range(n):
        L[i, :i+1] = L_flat[idx:idx+i+1]
        idx += i + 1
    return L


# --------------------------------------------------------------------------- #
#  MessagePack serialisation                                                    #
# --------------------------------------------------------------------------- #

def _pack_array(arr: np.ndarray) -> dict:
    arr = np.ascontiguousarray(arr, dtype=np.float64)
    return {
        '__ndarray__': True,
        'dtype':       'float64',
        'shape':       list(arr.shape),
        'data':        arr.tobytes(),
    }


def _prepare(obj):
    if isinstance(obj, np.ndarray):
        return _pack_array(obj)
    if isinstance(obj, dict):
        return {k: _prepare(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_prepare(x) for x in obj]
    return obj


# --------------------------------------------------------------------------- #
#  Manifest                                                                     #
# --------------------------------------------------------------------------- #

def _update_manifest(
    manifest_path: Path,
    msgpack_path:  Path,
    sha256:        str,
    response_name: str,
) -> None:
    """
    Update (or create) a JSON manifest file with an entry for this model.

    The manifest is a directory for the UI dropdown — informative only.
    The .msgpack file is the single source of truth for all model data.

    Entry format:
        {
            "id":            "hbmass_men",
            "label":         "Haemoglobin mass",
            "response_name": "Haemoglobin mass",
            "file":          "hbmass_men.msgpack",
            "sha256":        "a3f2c1..."
        }
    """
    if manifest_path.exists():
        with manifest_path.open('r', encoding='utf-8') as fh:
            manifest = json.load(fh)
        if 'models' not in manifest or not isinstance(manifest['models'], list):
            manifest = {'models': []}
    else:
        manifest = {'models': []}

    model_id  = msgpack_path.stem
    filename  = msgpack_path.name
    new_entry = {
        'id':            model_id,
        'label':         response_name,
        'response_name': response_name,
        'file':          filename,
        'sha256':        sha256,
    }

    # Replace existing entry with same id, or append
    models  = manifest['models']
    indices = [i for i, m in enumerate(models) if m.get('id') == model_id]
    if indices:
        models[indices[0]] = new_entry
    else:
        models.append(new_entry)

    with manifest_path.open('w', encoding='utf-8') as fh:
        json.dump(manifest, fh, indent=2, ensure_ascii=False)

    print(f"  Manifest updated: {manifest_path}  ({len(models)} model(s))")


# --------------------------------------------------------------------------- #
#  Main conversion                                                              #
# --------------------------------------------------------------------------- #

def convert(
    mat_path:      str | Path,
    msgpack_path:  str | Path,
    config_path:   str | Path | None = None,
    manifest_path: str | Path | None = None,
    cli_name:      str | None = None,
    cli_desc:      str | None = None,
) -> None:
    mat_path     = Path(mat_path)
    msgpack_path = Path(msgpack_path)

    print(f"Loading {mat_path} ...")
    data = _load_mat(mat_path)

    required = [
        'kernel', 'basis_function', 'predict_method', 'n_predictors',
        'n_train', 'predictor_names', 'predictor_location', 'predictor_scale',
        'beta', 'sigma', 'kernel_parameters', 'alpha_vec',
        'active_set_vectors', 'cholesky_L_flat',
    ]
    missing = [f for f in required if f not in data]
    if missing:
        raise ValueError(
            f"Missing fields in .mat file: {missing}\n"
            "Re-export with the current exportGPModel.m."
        )

    n = int(data['n_train'])
    d = int(data['n_predictors'])
    print(f"  n_train={n}, n_predictors={d}")

    print("  Reconstructing Cholesky L from flat array ...")
    L_flat = np.asarray(data['cholesky_L_flat'], dtype=np.float64).ravel()
    L      = _reconstruct_L(L_flat, n)

    kp = data['kernel_parameters']
    if not isinstance(kp, dict):
        raise ValueError(f"kernel_parameters should be a dict, got {type(kp)}.")
    kp_missing = [f for f in ['length_scales', 'alpha', 'sigma_f'] if f not in kp]
    if kp_missing:
        raise ValueError(f"kernel_parameters is missing fields: {kp_missing}")
    print(f"  kernel_parameters OK: "
          f"sigma_f={float(kp['sigma_f']):.4f}, "
          f"alpha={float(kp['alpha']):.4f}, "
          f"mean_length_scale={np.mean(kp['length_scales']):.2f}")

    names = data['predictor_names']
    if not isinstance(names, list):
        names = list(names)
    if len(names) != d:
        raise ValueError(
            f"predictor_names has {len(names)} entries but n_predictors={d}."
        )
    print(f"  predictor_names OK: {names[:3]} ...")

    # Base output
    out = {k: v for k, v in data.items() if k != 'cholesky_L_flat'}
    out['cholesky_L']             = L
    out['predictor_names']        = names
    out['predictor_descriptions'] = [''] * len(names)

    # Apply config
    yaml_meta = {}
    if config_path is not None:
        config_path = Path(config_path)
        print(f"  Applying config {config_path} ...")
        config, keep_missing, yaml_meta = _load_config(config_path)
        out = _apply_config(out, config, keep_missing)

    # Resolve response metadata (CLI > YAML > .mat fallback)
    response_name, response_desc = _resolve_response_meta(
        data, yaml_meta, cli_name, cli_desc
    )
    out['response_name']        = response_name
    out['response_description'] = response_desc
    print(f"  Response: {response_name!r}"
          + (f" — {response_desc!r}" if response_desc else ""))

    # Serialise
    print(f"  Serialising to MessagePack ...")
    payload = _prepare(out)
    packed  = msgpack.packb(payload, use_bin_type=True)
    msgpack_path.write_bytes(packed)

    # SHA-256 of the output file
    sha256 = hashlib.sha256(packed).hexdigest()

    size_mb = msgpack_path.stat().st_size / 1e6
    print(f"Done → {msgpack_path}  ({size_mb:.2f} MB)")
    print(f"  SHA-256: {sha256}")
    print(f"  Final model: {out['n_predictors']} predictors, {n} training points.")

    # Update manifest if requested
    if manifest_path is not None:
        _update_manifest(Path(manifest_path), msgpack_path, sha256, response_name)


# --------------------------------------------------------------------------- #
#  CLI                                                                          #
# --------------------------------------------------------------------------- #

def _parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description="Convert exportGPModel.m .mat output to .msgpack for deployment."
    )
    p.add_argument('mat',     help="Input .mat file")
    p.add_argument('msgpack', help="Output .msgpack file")
    p.add_argument('--config', dest='config', default=None,
                   help="Optional YAML config file (predictors, response metadata)")
    p.add_argument('--response-name',        dest='response_name',
                   help="Response variable name (overrides YAML and .mat)")
    p.add_argument('--response-description', dest='response_description',
                   help="Response variable description (overrides YAML)")
    p.add_argument('--manifest',             dest='manifest',
                   help="Path to manifest.json to update")
    return p.parse_args()


if __name__ == '__main__':
    args = _parse_args()
    convert(
        mat_path      = args.mat,
        msgpack_path  = args.msgpack,
        config_path   = args.config,
        manifest_path = args.manifest,
        cli_name      = args.response_name,
        cli_desc      = args.response_description,
    )
