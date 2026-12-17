/**
 * Dependency loader for the workspace page. Loads the CDN format decoders
 * first, then the local csv-utils.js and app.js bundles (classic scripts so
 * the page also works from file:// without CORS module errors).
 */
(function () {
  'use strict';

  const scripts: string[] = [
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
    'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js',
    'https://cdn.jsdelivr.net/npm/utif@3.1.0/UTIF.js',
    '/csv-utils.js',
    '/app.js',
  ];

  function load(src: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = false;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Failed to load dependency: ' + src));
      document.body.appendChild(script);
    });
  }

  (async () => {
    try {
      for (const src of scripts) await load(src);
    } catch (error) {
      const alert = document.getElementById('alertBanner');
      const message = document.getElementById('alertMessage');
      if (alert && message) {
        message.textContent = (error as Error).message + '. Reload the page once your connection is available.';
        alert.classList.remove('hidden');
        alert.classList.add('is-error');
      }
    }
  })();
})();
