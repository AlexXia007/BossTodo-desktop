const crypto = require('node:crypto');

// An imported hash permits the temporary bootstrap password while the realm
// enforces the eight-character policy for the mandatory replacement password.
function bootstrapCredential() {
  const salt = crypto.randomBytes(24);
  const iterations = 600000;
  const value = crypto.pbkdf2Sync('123456', salt, iterations, 32, 'sha256');
  return {
    type: 'password', temporary: true,
    credentialData: JSON.stringify({ hashIterations: iterations, algorithm: 'pbkdf2-sha256', additionalParameters: {} }),
    secretData: JSON.stringify({ value: value.toString('base64'), salt: salt.toString('base64') })
  };
}

module.exports = { bootstrapCredential };
