const VAIS_BUCKET_BASE_URL = 'https://apibucket.vais.co.in/api/v1/user';
const DEFAULT_VAIS_BUCKET_API_KEY =
  'fup_c2071568_e3b077b7f38fffa40bb1a02c6c5da4cf20b501bfccfe2e2648486ef5d497d676';

function getVaisBucketConfig() {
  return {
    apiKey: (process.env.VAIS_BUCKET_API_KEY || DEFAULT_VAIS_BUCKET_API_KEY).trim(),
    folderId: (process.env.VAIS_BUCKET_FOLDER_ID || '').trim() || null
  };
}

/**
 * Upload an image buffer to VaisBucket with public visibility.
 */
async function uploadProfileImageToVaisBucket({ buffer, fileName, mimeType, folderId = null }) {
  const { apiKey, folderId: defaultFolderId } = getVaisBucketConfig();
  if (!apiKey) {
    const err = new Error('VaisBucket API key is not configured on the server (VAIS_BUCKET_API_KEY).');
    err.statusCode = 503;
    throw err;
  }

  const targetFolderId = folderId || defaultFolderId;
  const safeFileName = (fileName || 'profile-avatar.png').replace(/[^a-zA-Z0-9._-]/g, '_');

  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimeType || 'image/png' }), safeFileName);
  form.append('visibility', 'public');
  if (targetFolderId) {
    form.append('folderId', targetFolderId);
  }

  const response = await fetch(`${VAIS_BUCKET_BASE_URL}/files/upload`, {
    method: 'POST',
    headers: {
      'X-API-Key': apiKey
    },
    body: form
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload?.success || !payload?.data?.fileUrl) {
    const err = new Error(payload?.message || `VaisBucket upload failed (HTTP ${response.status}).`);
    err.statusCode = response.status >= 400 && response.status < 500 ? response.status : 502;
    throw err;
  }

  return payload.data;
}

/**
 * Best-effort deletion of a previously uploaded file from VaisBucket.
 */
async function deleteFileFromVaisBucket(fileId) {
  const { apiKey } = getVaisBucketConfig();
  if (!apiKey || !fileId) return false;

  try {
    const response = await fetch(
      `${VAIS_BUCKET_BASE_URL}/files/${encodeURIComponent(fileId)}`,
      {
        method: 'DELETE',
        headers: {
          'X-API-Key': apiKey
        }
      }
    );
    return response.ok;
  } catch (err) {
    console.warn('[VaisBucket] Failed to delete previous file:', err.message);
    return false;
  }
}

module.exports = {
  uploadProfileImageToVaisBucket,
  deleteFileFromVaisBucket
};
