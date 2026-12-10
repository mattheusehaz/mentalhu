/* Image links remain usable when the optional, keyboard-accessible viewer cannot run. */
(() => {
  'use strict';
  const viewer = document.querySelector('[data-provider-photo-viewer]');
  if (!viewer || typeof viewer.showModal !== 'function') return;
  const links = [...document.querySelectorAll('[data-provider-photo]')].filter(link => /^\/provider-photos\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(link.getAttribute('href') || ''));
  if (!links.length) return;
  const image = viewer.querySelector('[data-photo-large]');
  const caption = viewer.querySelector('[data-photo-description]');
  const counter = viewer.querySelector('[data-photo-counter]');
  const error = viewer.querySelector('[data-photo-error]');
  const previous = viewer.querySelector('[data-photo-previous]');
  const next = viewer.querySelector('[data-photo-next]');
  const close = viewer.querySelector('[data-photo-close]');
  let current = 0, opener = null;

  function show(index) {
    current = Math.max(0,Math.min(index,links.length - 1));
    const link = links[current];
    error.hidden = true;
    image.alt = link.dataset.photoAlt || 'Szolgáltatói fénykép';
    image.src = link.getAttribute('href');
    caption.textContent = link.dataset.photoCaption || '';
    counter.textContent = (current + 1) + ' / ' + links.length + ' kép';
    previous.disabled = current === 0;
    next.disabled = current === links.length - 1;
  }

  links.forEach((link,index) => {
    link.addEventListener('click',event => {
      // Modified clicks retain the normal open-in-tab behavior.
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      try {
        show(index);
        viewer.showModal();
      } catch { return; }
      event.preventDefault();
      opener = link;
      document.documentElement.classList.add('provider-gallery-open');
      close.focus();
    });
  });
  image.addEventListener('error',() => { error.hidden = false; });
  image.addEventListener('load',() => { error.hidden = true; });
  previous.addEventListener('click',() => show(current - 1));
  next.addEventListener('click',() => show(current + 1));
  close.addEventListener('click',() => viewer.close());
  viewer.addEventListener('keydown',event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); show(current - 1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); show(current + 1); }
  });
  viewer.addEventListener('click',event => {
    if (event.target !== viewer) return;
    const bounds = viewer.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) viewer.close();
  });
  viewer.addEventListener('close',() => {
    document.documentElement.classList.remove('provider-gallery-open');
    opener?.focus({preventScroll:true});
  });
})();
