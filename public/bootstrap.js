(function () {
  'use strict';
  const scripts = [
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
    'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js',
    'https://cdn.jsdelivr.net/npm/utif@3.1.0/UTIF.js',
    '/csv-utils.js',
    '/app.js',
  ];
  function load(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = false;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Gagal memuat dependensi: ' + src));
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
        message.textContent = error.message + '. Muat ulang halaman setelah koneksi tersedia.';
        alert.classList.remove('hidden');
        alert.classList.add('is-error');
      }
    }
  })();
})();
