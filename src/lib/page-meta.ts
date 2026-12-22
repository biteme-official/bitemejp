// Head-only updates for SPA navigation. Page layout and copy stay in their existing components.
export function setPageMeta(title: string, description: string, canonical: string, image?: string, type = 'website') {
  document.title = title;
  const meta = (key: 'name' | 'property', name: string, value: string) => {
    let el = document.querySelector(`meta[${key}="${name}"]`) as HTMLMetaElement | null;
    if (!el) {
      el = document.createElement('meta');
      el.setAttribute(key, name);
      document.head.appendChild(el);
    }
    el.content = value;
  };
  meta('name', 'description', description);
  meta('property', 'og:title', title);
  meta('property', 'og:description', description);
  meta('property', 'og:url', canonical);
  meta('property', 'og:type', type);
  meta('name', 'twitter:title', title);
  meta('name', 'twitter:description', description);
  if (image) {
    meta('property', 'og:image', image);
    meta('name', 'twitter:image', image);
  }
  let link = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  if (!link) {
    link = document.createElement('link');
    link.rel = 'canonical';
    document.head.appendChild(link);
  }
  link.href = canonical;
}
