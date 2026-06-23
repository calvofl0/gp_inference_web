// Model Loader - Fetch and decode MessagePack models

import * as MessagePack from 'https://cdn.jsdelivr.net/npm/@msgpack/msgpack@3/+esm';

/**
 * Unpack nested arrays from MessagePack format
 * Handles __ndarray__ encoded numeric arrays
 * @param {*} obj - Raw decoded MessagePack object
 * @returns {*} Unpacked object with Float64Array for numeric arrays
 */
function unpackArrays(obj) {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    if (obj.__ndarray__) {
      // Unpack numeric array
      const buf = obj.data.buffer.slice(
        obj.data.byteOffset,
        obj.data.byteOffset + obj.data.byteLength
      );
      return { flat: new Float64Array(buf), shape: obj.shape };
    }
    // Recursively unpack nested objects
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [k, unpackArrays(v)])
    );
  }
  if (Array.isArray(obj)) {
    return obj.map(unpackArrays);
  }
  return obj;
}

/**
 * Load a model from a URL
 * @param {string} url - URL to the .msgpack file
 * @returns {Promise<Object>} Unpacked model object
 */
export async function loadModel(url) {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to load model: ${resp.status} ${resp.statusText}`);
  }
  const buf = await resp.arrayBuffer();
  const raw = MessagePack.decode(new Uint8Array(buf));
  return unpackArrays(raw);
}

/**
 * Load a model from a local file (File API - never uploaded)
 * @param {File} file - File object from file input
 * @returns {Promise<Object>} Unpacked model object
 */
export async function loadModelFromFile(file) {
  const buf = await file.arrayBuffer();
  const raw = MessagePack.decode(new Uint8Array(buf));
  return unpackArrays(raw);
}

/**
 * Compute SHA-256 hash of a model file
 * @param {ArrayBuffer} buffer - Model file buffer
 * @returns {Promise<string>} Hex-encoded SHA-256 hash
 */
export async function computeSHA256(buffer) {
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Check if cached model is still valid
 * @param {string} modelId - Model identifier
 * @param {string} expectedSHA256 - Expected SHA-256 hash
 * @returns {boolean} True if cache is valid
 */
export function isCacheValid(modelId, expectedSHA256) {
  try {
    const cachedHash = localStorage.getItem(`model_${modelId}_sha256`);
    return cachedHash === expectedSHA256;
  } catch {
    return false;
  }
}

/**
 * Store model hash in cache
 * @param {string} modelId - Model identifier
 * @param {string} sha256 - SHA-256 hash
 */
export function cacheModelHash(modelId, sha256) {
  try {
    localStorage.setItem(`model_${modelId}_sha256`, sha256);
  } catch (e) {
    console.warn('Failed to cache model hash:', e);
  }
}
