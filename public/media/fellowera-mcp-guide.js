// Keep the full outline, instructions and fragment links available without scripts.
(() => {
  const outline = document.querySelector('.mcp-outline');
  const guide = document.querySelector('.mcp-guide');
  if (!outline || !guide) return;

  const links = [...outline.querySelectorAll('nav:not(.manual-chapters) a[href^="#"]')];
  const anchors = new Map(links.map(link => [link.hash.slice(1), link]));
  const sections = [...guide.querySelectorAll('[id]')].filter(node => anchors.has(node.id));
  const mobile = window.matchMedia('(max-width: 50rem)');
  const toggle = document.createElement('button');
  toggle.className = 'outline-toggle';
  toggle.type = 'button';
  toggle.setAttribute('aria-controls', 'guide-sections');
  toggle.textContent = 'Choose your app';
  outline.prepend(toggle);
  outline.classList.add('interactive');

  function expand(open) {
    toggle.setAttribute('aria-expanded', String(open));
  }
  function chooseApp() {
    expand(true);
    outline.querySelector('.all-chapters').open = false;
    document.getElementById('connect').focus({ preventScroll: true });
    outline.scrollTop = 0;
    document.getElementById('guide-sections').scrollTop = 0;
  }
  expand(location.hash === '#connect');
  toggle.addEventListener('click', () => expand(toggle.getAttribute('aria-expanded') !== 'true'));
  outline.addEventListener('click', event => {
    if (event.target.closest('a')) expand(false);
  });
  outline.addEventListener('keydown', event => {
    if (event.key === 'Escape' && mobile.matches) {
      expand(false);
      toggle.focus();
    }
  });
  guide.addEventListener('click', event => {
    if (event.target.closest('a[href="#connect"]')) chooseApp();
    else expand(false);
  });

  let active;
  let frame;
  function update() {
    frame = null;
    const limit = (mobile.matches ? toggle.offsetHeight : 0) + 95;
    const current = sections.findLast(node => node.getBoundingClientRect().top <= limit);
    const next = anchors.get(current?.id);
    if (active === next) return;
    active?.removeAttribute('aria-current');
    active = next;
    active?.setAttribute('aria-current', 'location');
    toggle.textContent = active ? 'Guide · ' + active.textContent : 'Choose your app';
    if (!active || mobile.matches || outline.matches(':focus-within, :hover')) return;
    const top = active.offsetTop;
    if (top < outline.scrollTop || top + active.offsetHeight > outline.scrollTop + outline.clientHeight) {
      outline.scrollTop = top - outline.clientHeight / 2;
    }
  }
  function schedule() {
    frame ??= requestAnimationFrame(update);
  }
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  window.addEventListener('hashchange', () => {
    if (location.hash === '#connect') chooseApp();
    else expand(false);
    schedule();
  });
  guide.addEventListener('toggle', schedule, true);

  for (const block of guide.querySelectorAll('.endpoint, pre, blockquote')) {
    const source = (!block.matches('blockquote') && block.querySelector('code')) || document.createElement('span');
    if (!source.parentNode) {
      source.append(...block.childNodes);
      block.append(source);
    }
    const button = document.createElement('button');
    const label = block.matches('pre') ? 'Copy code' : source.textContent.startsWith('https://') ? 'Copy URL' : 'Copy prompt';
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('aria-live', 'polite');
    let reset;
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(source.textContent.trim());
        button.textContent = 'Copied';
      } catch {
        window.getSelection()?.selectAllChildren(source);
        button.textContent = 'Selected · copy manually';
      }
      clearTimeout(reset);
      reset = setTimeout(() => { button.textContent = label; }, 2600);
    });
    block.classList.add('copyable');
    block.append(button);
  }
  schedule();
})();
