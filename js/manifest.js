// Manifest Handler - Load manifest and populate model dropdown

/**
 * Load the model manifest
 * @returns {Promise<Object>} Manifest object
 */
export async function loadManifest() {
  const resp = await fetch('models/manifest.json');
  if (!resp.ok) {
    throw new Error(`Failed to load manifest: ${resp.status} ${resp.statusText}`);
  }
  return await resp.json();
}

/**
 * Populate the model dropdown with options from manifest
 * @param {Object} manifest - Manifest object with models array
 * @param {HTMLSelectElement} selectElement - Select element to populate
 */
export function populateModelDropdown(manifest, selectElement) {
  // Clear existing options except the first placeholder
  while (selectElement.options.length > 1) {
    selectElement.remove(1);
  }

  // Add model options
  manifest.models.forEach(model => {
    const option = document.createElement('option');
    option.value = model.id;
    option.textContent = `${model.label} (${model.id})`;
    option.dataset.file = model.file;
    option.dataset.sha256 = model.sha256;
    option.dataset.responseName = model.response_name;
    selectElement.appendChild(option);
  });

  // Add custom file option
  const customOption = document.createElement('option');
  customOption.value = 'custom';
  customOption.textContent = 'Custom (.msgpack file)';
  selectElement.appendChild(customOption);
}

/**
 * Get model metadata from selected option
 * @param {HTMLSelectElement} selectElement - Select element
 * @returns {Object|null} Model metadata or null if none selected
 */
export function getSelectedModelMetadata(selectElement) {
  const selectedOption = selectElement.options[selectElement.selectedIndex];
  if (!selectedOption || !selectedOption.value || selectedOption.value === '') {
    return null;
  }
  if (selectedOption.value === 'custom') {
    return { id: 'custom', file: null, sha256: null, responseName: 'Prediction' };
  }
  return {
    id: selectedOption.value,
    file: selectedOption.dataset.file,
    sha256: selectedOption.dataset.sha256,
    responseName: selectedOption.dataset.responseName || 'Prediction'
  };
}
