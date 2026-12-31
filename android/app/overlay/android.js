
;(() => {
  if (!window.Android) return;
  document.addEventListener('click', async event => {
    const link = event.target.closest('a[download]');
    if (!link) return;
    event.preventDefault();
    const name = link.download || 'orbis-wrapped-data.json';
    const response = await fetch(link.href);
    if (!response.ok) { alert('Nothing to export yet.'); return; }
    const reader = new FileReader();
    reader.onload = () => Android.save(name, reader.result.split(',')[1]);
    reader.readAsDataURL(await response.blob());
  }, true);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => Android.copy(t) } });
  window.androidBack = () => {
    const story = document.getElementById('experience');
    if (story.classList.contains('hidden')) return false;
    const first = Number(document.getElementById('cur-num').textContent) <= 1;
    document.getElementById(first ? 'menu-btn' : 'prev-btn').click();
    return true;
  };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode;
    node.nodeValue = node.nodeValue.replace(/\b(this|another) computer\b/g, '$1 device');
  }
})();
