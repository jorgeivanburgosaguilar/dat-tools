import adapter from '@sveltejs/adapter-static';

/** @type {import('@sveltejs/kit').Config} */
const config = {
  kit: {
    adapter: adapter({
      pages: 'build',
      assets: 'build',
      fallback: undefined,
      precompress: false,
      strict: true
    }),
    // Resource-loading policy only (no script-src/style-src, so the inline theme script and
    // Svelte's styles are untouched). Rendered Markdown/HTML is untrusted: this stops it from
    // fetching remote images, media or fonts, which would leak the viewer's request to a third party.
    csp: {
      directives: {
        'img-src': ['self', 'data:', 'blob:'],
        'media-src': ['self', 'data:', 'blob:'],
        'font-src': ['self', 'data:'],
        'connect-src': ['self'],
        'object-src': ['none']
      }
    }
  }
};

export default config;
