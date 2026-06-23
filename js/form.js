// Form Rendering and Output Display

import { predictMean, confidenceHalfWidth } from './inference.js';

/**
 * Render predictor input form dynamically
 * @param {Object} model - GP model object
 * @param {HTMLElement} container - Container element for the form
 */
export function renderPredictorForm(model, container) {
  container.innerHTML = '';

  const predictorNames = model.predictor_names || [];
  const predictorDescriptions = model.predictor_descriptions || [];

  predictorNames.forEach((name, idx) => {
    const label = document.createElement('label');

    // Predictor name
    const nameText = document.createTextNode(name);
    label.appendChild(nameText);

    // Tooltip icon if description exists
    const description = predictorDescriptions[idx] || '';
    if (description.trim()) {
      const tooltipIcon = document.createElement('span');
      tooltipIcon.className = 'tooltip-icon';
      tooltipIcon.textContent = 'ⓘ';
      tooltipIcon.dataset.tooltip = description;
      label.appendChild(tooltipIcon);
    }

    // Input field
    const input = document.createElement('input');
    input.type = 'number';
    input.name = name;
    input.step = 'any';
    input.required = true;
    label.appendChild(input);

    container.appendChild(label);
  });
}

/**
 * Get predictor values from form inputs
 * @param {HTMLElement} formContainer - Container with input fields
 * @returns {Float64Array|null} Array of predictor values or null if invalid
 */
export function getPredictorValues(formContainer) {
  const inputs = formContainer.querySelectorAll('input[type="number"]');
  const values = new Float64Array(inputs.length);

  for (let i = 0; i < inputs.length; i++) {
    const value = parseFloat(inputs[i].value);
    if (isNaN(value) || inputs[i].value.trim() === '') {
      return null;
    }
    values[i] = value;
  }

  return values;
}

/**
 * Fill form inputs with values
 * @param {HTMLElement} formContainer - Container with input fields
 * @param {Object} values - Object mapping field names to values
 */
export function fillFormInputs(formContainer, values) {
  const inputs = formContainer.querySelectorAll('input[type="number"]');
  inputs.forEach(input => {
    const name = input.name;
    if (name in values) {
      input.value = values[name];
    }
  });
}

/**
 * Display prediction result
 * @param {Object} model - GP model object
 * @param {Float64Array} xRaw - Raw input values
 * @param {number} coveragePercent - Coverage percentage (0-99)
 * @param {HTMLElement} outputContainer - Output container element
 * @param {string} responseName - Name of the response variable
 */
export function displayPrediction(model, xRaw, coveragePercent, outputContainer, responseName) {
  const mean = predictMean(model, xRaw);
  const coverage = coveragePercent / 100;
  const halfWidth = confidenceHalfWidth(model, xRaw, coverage);

  // Update response name
  const responseNameElement = document.getElementById('response-name');
  if (responseNameElement) {
    responseNameElement.textContent = responseName + ':';
  }

  // Update response tooltip if available
  const responseTooltip = document.getElementById('response-tooltip');
  if (responseTooltip && model.response_description) {
    responseTooltip.dataset.tooltip = model.response_description;
    responseTooltip.textContent = 'ⓘ';
    responseTooltip.style.display = 'inline';
  } else if (responseTooltip) {
    responseTooltip.style.display = 'none';
  }

  // Format result value
  const resultValueElement = document.getElementById('result-value');
  if (coveragePercent > 0) {
    resultValueElement.textContent =
      `${mean.toFixed(1)} ± ${halfWidth.toFixed(1)}  (${coveragePercent}% CI)`;
  } else {
    resultValueElement.textContent = mean.toFixed(1);
  }

  // Show output container
  outputContainer.classList.add('visible');
}

/**
 * Clear prediction output
 * @param {HTMLElement} outputContainer - Output container element
 */
export function clearPrediction(outputContainer) {
  outputContainer.classList.remove('visible');
}
