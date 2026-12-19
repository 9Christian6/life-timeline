const byId = id => document.getElementById(id);
const timeline = byId('timeline');
const monthStart = byId('month-start');
const monthEnd = byId('month-end');
const monthScrubber = byId('month-scrubber');
const monthRange = byId('month-range');
const monthPreview = byId('month-preview');
const monthSections = new Map();
const detail = byId('detail');
const viewer = byId('viewer');
const select = byId('month-select');
const sort = byId('sort-select');
const photoFolders = byId('photo-folders');
const dayData = new Map();
const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const formatDay = date => dateFormat.format(new Date(date));
const labels = { timeline: 'Timeline', photos: 'Photos', journal: 'Journal', walks: 'Walks' };
let library;
let currentView = 'timeline';
let months = [];
let firstMonth = 0;
let nextMonth = 0;
let scrollingFrame = 0;
let previewTimer;
let scrubbing = false;
let selection;
let loading = false;
let detailHash;
let routeMap;
const storedFolders = JSON.parse(localStorage.getItem('photo-folders') || '{}');
let excludedFolders = new Set(storedFolders.excluded ?? []);
let hideWhatsApp = storedFolders.hideWhatsApp ?? true;
sort.value = localStorage.getItem('timeline-order') === 'oldest' ? 'oldest' : 'newest';
const oldestFirst = () => currentView === 'timeline' && sort.value === 'oldest';
const monthLabel = month => monthFormat.format(new Date(month + '-01'));

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function get(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('Could not load this item.');
  return response.json();
}

function loadDay(date) {
  if (!dayData.has(date)) {
    dayData.set(date, get('/api/day/' + date).catch(error => {
      dayData.delete(date);
      throw error;
    }));
  }
  return dayData.get(date);
}

function link(label, hash) {
  const anchor = element('a', label);
  anchor.href = '#' + hash;
  return anchor;
}

function visibleMedia(day) {
  return { ...day, photos: day.photos.filter(media =>
    !excludedFolders.has(media.folder) && !(hideWhatsApp && media.whatsapp)
  ) };
}

function visiblePhotoCount(day) {
  if (!day.photo_folders) return day.photos;
  return day.photo_folders.reduce((total, folder) => {
    if (excludedFolders.has(folder.folder)) return total;
    return total + folder.count - (hideWhatsApp ? folder.whatsapp : 0);
  }, 0);
}

function viewDays(days) {
  switch (currentView) {
    case 'photos': return days.filter(day => day.photos);
    case 'journal': return days.filter(day => day.journal);
    case 'walks': return days.filter(day => day.routes);
    default: return days.filter(day => day.photos || day.journal || day.routes);
  }
}

function renderView(preferredMonth) {
  const visible = library.days.map(day => ({ ...day, photos: visiblePhotoCount(day) }));
  const view = viewDays(visible);
  const days = oldestFirst() ? view.toReversed() : view;
  months = [...Map.groupBy(days, day => day.date.slice(0, 7))];
  select.replaceChildren(...months.map(([month]) => {
    const option = element('option', monthLabel(month));
    option.value = month;
    return option;
  }));
  byId('page-title').textContent = labels[currentView];
  byId('jump').hidden = !months.length;
  byId('sort').hidden = currentView !== 'timeline';
  byId('photo-folders-button').hidden = currentView === 'walks';
  monthScrubber.hidden = currentView !== 'timeline' || months.length < 2;
  monthRange.max = Math.max(0, months.length - 1);
  const counts = [
    ['photo or video', 'photos and videos', visible.reduce((count, day) => count + day.photos, 0)],
    ['journal entry', 'journal entries', library.journals],
    ['walk', 'walks', library.routes],
  ];
  byId('counts').textContent = counts.map(([one, plural, number]) =>
    number.toLocaleString() + ' ' + (number === 1 ? one : plural)
  ).join(' · ');
  const messages = [...library.warnings];
  if (currentView === 'walks' && !library.routes) messages.push('Import Location Tracker routes or add GPX or KML files, then reload this view.');
  if (!days.length && currentView !== 'walks') messages.push('No entries in this view.');
  byId('status').textContent = messages.join('\n');
  byId('status').hidden = !messages.length;
  startAt(Math.max(0, months.findIndex(([month]) => month === preferredMonth)));
}

function startAt(index) {
  dayObserver.disconnect();
  monthSections.clear();
  timeline.replaceChildren();
  if (currentView === 'walks' && library.undated.length) {
    const section = element('section', '', 'month');
    section.append(element('h2', 'Undated walks'));
    const links = element('div', '', 'day-links');
    links.append(...library.undated.map(route => link(route.name, 'route=' + route.id)));
    section.append(links);
    timeline.append(section);
  }
  firstMonth = index;
  nextMonth = index;
  if (months[index]) {
    timeline.append(buildMonth(index));
    nextMonth++;
    setCurrentMonth(index);
  }
  watchMonthBoundaries();
}

function buildMonth(index) {
  const [month, days] = months[index];
  const section = element('section', '', 'month');
  section.append(element('h2', monthLabel(month)));
  for (const day of days) {
    const node = element('article', '', 'day');
    if (oldestFirst()) node.dataset.oldestFirst = '';
    if (currentView === 'journal') node.classList.add('has-journal');
    if (day.photos && (currentView === 'timeline' || currentView === 'photos')) {
      node.classList.add('has-photos');
    }
    node.append(makeDayHeader(day));
    section.append(node);
    if (node.classList.contains('has-photos')) {
      const grid = element('div', '', 'grid');
      grid.setAttribute('aria-busy', 'true');
      for (let i = 0; i < day.photos; i++) grid.append(element('div', '', 'tile'));
      node.append(grid);
    }
    if (node.classList.contains('has-journal')) {
      const entries = element('div', '', 'journal-entries');
      entries.setAttribute('aria-busy', 'true');
      node.append(entries);
    }
    if (node.classList.contains('has-photos') || node.classList.contains('has-journal')) {
      node.dataset.date = day.date;
      dayObserver.observe(node);
    }
  }
  monthSections.set(index, section);
  return section;
}

const monthBoundaries = new IntersectionObserver(entries => {
  let changed = false;
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    if (entry.target === monthStart && firstMonth > 0) {
      const anchor = monthSections.get(firstMonth);
      const offset = anchor.getBoundingClientRect().top;
      anchor.before(buildMonth(--firstMonth));
      window.scrollBy(0, anchor.getBoundingClientRect().top - offset);
      changed = true;
    } else if (entry.target === monthEnd && nextMonth < months.length) {
      timeline.append(buildMonth(nextMonth++));
      changed = true;
    }
  }
  // Observe the new positions, including short months that leave a boundary in view.
  if (changed) watchMonthBoundaries();
}, { rootMargin: '350px 0px 450px' });

function watchMonthBoundaries() {
  monthBoundaries.disconnect();
  monthStart.hidden = firstMonth === 0;
  monthEnd.hidden = nextMonth >= months.length;
  if (!monthStart.hidden) monthBoundaries.observe(monthStart);
  if (!monthEnd.hidden) monthBoundaries.observe(monthEnd);
}

function viewportMonthLine() {
  return window.innerWidth <= 720
    ? document.querySelector('.sidebar').getBoundingClientRect().bottom + 18
    : 48;
}

function previewMonth(index) {
  monthPreview.textContent = monthLabel(months[index][0]);
  const fraction = index / Math.max(1, months.length - 1);
  monthPreview.style.setProperty('--month-position', fraction * 100 + '%');
}

function setCurrentMonth(index) {
  select.selectedIndex = index;
  monthRange.value = index;
  monthRange.setAttribute('aria-valuetext', monthLabel(months[index][0]));
  previewMonth(index);
}

function revealMonthPreview() {
  monthScrubber.classList.add('previewing');
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => monthScrubber.classList.remove('previewing'), 900);
}

function jumpToMonth(index) {
  if (!months[index]) return;
  if (!monthSections.has(index)) startAt(index);
  const section = monthSections.get(index);
  window.scrollBy(0, section.getBoundingClientRect().top - viewportMonthLine());
  setCurrentMonth(index);
}

function previewScrolledMonth() {
  scrollingFrame = 0;
  if (monthScrubber.hidden || scrubbing || !monthSections.size) return;
  const line = viewportMonthLine() + 1;
  let visible = firstMonth;
  while (visible + 1 < nextMonth && monthSections.get(visible + 1).getBoundingClientRect().top <= line) {
    visible++;
  }
  setCurrentMonth(visible);
  revealMonthPreview();
}

function makeDayHeader(day) {
  const header = element('header', '', 'day-header');
  const links = element('div', '', 'day-links');
  if (day.journal && currentView !== 'journal') links.append(link('Journal', 'journal=' + day.date));
  if (day.routes) links.append(link(day.routes === 1 ? 'Walk route' : day.routes + ' walks', 'walks=' + day.date));
  header.append(element('h3', formatDay(day.date)), links);
  return header;
}

const dayObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const node = entry.target;
    dayObserver.unobserve(node);
    if (node.classList.contains('has-photos')) fillPhotos(node);
    if (node.classList.contains('has-journal')) fillJournal(node);
  }
}, { rootMargin: '350px' });

function journalParagraphs(entries) {
  return entries.map(text => element('p', text, 'entry'));
}

async function fillJournal(node) {
  const entries = node.querySelector('.journal-entries');
  try {
    const day = visibleMedia(await loadDay(node.dataset.date));
    entries.replaceChildren(...journalParagraphs(day.journal));
    if (day.photos.length) {
      const strip = element('div', '', 'journal-photos');
      strip.setAttribute('role', 'group');
      strip.setAttribute('aria-label', 'Photos and videos');
      strip.append(...day.photos.map((media, index) => {
        const tile = mediaTile('a', media);
        tile.href = mediaSource(media);
        tile.addEventListener('click', event => {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openMedia(node.dataset.date, day, index);
        });
        return tile;
      }));
      entries.append(strip);
    }
  } catch (error) {
    entries.replaceChildren(element('p', error.message));
  } finally {
    entries.removeAttribute('aria-busy');
  }
}

function mediaTile(tag, media) {
  const tile = element(tag, '', 'tile');
  const image = element('img');
  image.alt = '';
  image.decoding = 'async';
  image.loading = 'lazy';
  image.src = '/thumb/' + media.id;
  image.addEventListener('error', () => {
    image.hidden = true;
    tile.append(element('span', 'Preview unavailable', 'failure'));
  });
  tile.title = media.name;
  tile.setAttribute('aria-label', media.name);
  tile.append(image);
  if (media.video) tile.append(element('span', '▶', 'play'));
  return tile;
}

async function fillPhotos(node) {
  const grid = node.querySelector('.grid');
  try {
    const stored = visibleMedia(await loadDay(node.dataset.date));
    const data = Object.hasOwn(node.dataset, 'oldestFirst') ? { ...stored, photos: stored.photos.toReversed() } : stored;
    grid.replaceChildren(...data.photos.map((media, index) => {
      const tile = mediaTile('button', media);
      tile.type = 'button';
      tile.onclick = () => openMedia(node.dataset.date, data, index);
      return tile;
    }));
  } catch (error) {
    grid.replaceChildren(element('p', error.message));
  } finally {
    grid.removeAttribute('aria-busy');
  }
}

function openMedia(date, data, index) {
  selection = { date, data, index };
  if (!viewer.open) viewer.showModal();
  showMedia();
}

function mediaSource(media) {
  return (media.converted ? '/preview/' : '/media/') + media.id;
}

function stopViewerMedia() {
  const display = byId('media-display');
  const video = display.querySelector('video');
  display.replaceChildren();
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}

function showVideo(display, item) {
  const video = element('video');
  const status = element('p', 'Preparing video…', 'video-status');
  status.hidden = true;
  status.setAttribute('role', 'status');
  video.controls = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.poster = '/thumb/' + item.id;
  let converted = false;
  let resumeAt = 0;
  function useCompatibleVideo() {
    if (converted || video.parentElement !== display) return;
    converted = true;
    resumeAt = video.currentTime;
    const keepPlaying = !video.paused;
    status.hidden = false;
    video.src = '/playback/' + item.id;
    if (keepPlaying) video.play().catch(() => {});
  }
  video.addEventListener('loadedmetadata', () => {
    if (!video.videoWidth && !converted) {
      useCompatibleVideo();
      return;
    }
    if (resumeAt > 0) video.currentTime = Math.min(resumeAt, video.duration);
    status.hidden = true;
  });
  video.addEventListener('error', () => {
    if (video.parentElement !== display) return;
    if (!converted) useCompatibleVideo();
    else {
      stopViewerMedia();
      display.append(element('p', 'This video could not be played. Use Original to open it separately.'));
    }
  });
  display.append(video, status);
  video.src = mediaSource(item);
}

function showMedia() {
  const { date, data, index } = selection;
  const item = data.photos[index];
  byId('viewer-title').textContent = item.name + ' · ' + (index + 1) + ' / ' + data.photos.length;
  const original = byId('media-original');
  original.href = '/media/' + item.id;
  original.download = item.name;
  const display = byId('media-display');
  stopViewerMedia();
  if (item.video) {
    showVideo(display, item);
  } else {
    const media = element('img');
    media.alt = item.name;
    media.addEventListener('error', () => {
      if (media.parentElement === display) {
        display.replaceChildren(element('p', 'This file could not be displayed. Use Original to open it separately.'));
      }
    });
    display.append(media);
    media.src = mediaSource(item);
  }
  byId('previous').disabled = index === 0;
  byId('next').disabled = index === data.photos.length - 1;
  const links = [];
  if (data.journal.length) links.push(link('Journal · ' + formatDay(date), 'journal=' + date));
  if (data.routes.length) links.push(link('Walk routes', 'walks=' + date));
  byId('viewer-links').replaceChildren(...links);
}

function stepMedia(delta) {
  const next = selection.index + delta;
  if (next >= 0 && next < selection.data.photos.length) {
    selection.index = next;
    showMedia();
  }
}

const walkColors = ['#226046', '#285bb5', '#a13f6c', '#9c4c08', '#7043aa', '#007184', '#aa3630', '#4b671e'];
const walkColor = index => walkColors[index] ?? `hsl(${Math.round(index * 137.508) % 360} 70% 35%)`;

function drawRoutes(container, status, walks, reset) {
  const map = L.map(container, {
    renderer: L.canvas({ tolerance: 5 }),
    scrollWheelZoom: true,
    wheelPxPerZoomLevel: 110,
    zoomSnap: 0.25,
    zoomDelta: 0.5,
    maxZoom: 19,
  });
  map.attributionControl.setPrefix(false);
  const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    referrerPolicy: 'origin',
  });
  let loaded = false;
  tiles.on('loading', () => { loaded = false; });
  tiles.on('tileload', () => {
    loaded = true;
    status.hidden = true;
  });
  tiles.on('load', () => { status.hidden = loaded; });
  tiles.addTo(map);
  const bounds = L.latLngBounds([]);
  const paths = walks.map(walk => walk.segments.map(segment => segment.map(([lon, lat]) => [lat, lon])));
  for (const path of paths) {
    L.polyline(path, { color: '#ffffff', weight: 8, opacity: 0.92, interactive: false }).addTo(map);
  }
  const layers = walks.map(({ color, control }, index) => {
    const path = paths[index];
    const line = L.polyline(path, { color, weight: 4, opacity: 1 }).addTo(map);
    const start = L.circleMarker(path[0][0],
      { radius: 5, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 }).addTo(map);
    const end = L.circleMarker(path.at(-1).at(-1),
      { radius: 5, color: '#fff', weight: 2, fillColor: control ? color : '#9e5337', fillOpacity: 1 }).addTo(map);
    bounds.extend(line.getBounds());
    return { line, start, end, control };
  });
  const fitOptions = { padding: [24, 24], maxZoom: 17 };
  function focusWalk(selected, reveal = false) {
    for (const layer of layers) {
      const active = layer === selected;
      layer.line.setStyle({ weight: active ? 6 : 4 });
      layer.control?.setAttribute('aria-pressed', String(active));
    }
    if (selected) {
      selected.line.bringToFront();
      selected.start.bringToFront();
      selected.end.bringToFront();
    }
    if (reset) reset.disabled = !selected;
    const target = selected ? selected.line.getBounds() : bounds;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reveal) {
      container.style.scrollMarginTop = detail.querySelector('.detail-header').offsetHeight + 6 + 'px';
      container.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' });
    }
    map.stop();
    if (reducedMotion) {
      map.fitBounds(target, { ...fitOptions, animate: false });
    } else {
      map.flyToBounds(target, { ...fitOptions, duration: 0.55 });
    }
  }
  for (const layer of layers) {
    const focus = () => focusWalk(layer);
    layer.line.on('click', focus);
    layer.start.on('click', focus);
    layer.end.on('click', focus);
    layer.control?.addEventListener('click', () => focusWalk(layer, true));
  }
  reset?.addEventListener('click', () => focusWalk(null, true));
  map.fitBounds(bounds, fitOptions);
  return map;
}

function renderWalkMap(content, walks, footer, reset = null) {
  const map = element('div', '', 'route-map');
  map.setAttribute('aria-label', walks.length > 1 ? 'Walking routes map' : 'Walking route map');
  map.setAttribute('role', 'region');
  const status = element('p', 'Map tiles unavailable.', 'map-status');
  status.hidden = true;
  content.replaceChildren(map, status, ...footer);
  return drawRoutes(map, status, walks, reset);
}

async function showDayWalks(content, routes, hash) {
  const results = await Promise.allSettled(routes.map(route => get('/api/route/' + route.id)));
  if (location.hash.slice(1) !== hash || !detail.open) return;
  const legend = element('ul', '', 'walk-legend');
  const walks = [];
  routes.forEach((route, index) => {
    const row = element('li');
    const details = link(route.name, 'route=' + route.id);
    const result = results[index];
    if (result.status === 'fulfilled') {
      const color = walkColor(index);
      const control = element('button', route.name, 'walk-focus');
      control.type = 'button';
      control.setAttribute('aria-pressed', 'false');
      const swatch = element('span', '', 'walk-swatch');
      swatch.setAttribute('aria-hidden', 'true');
      swatch.style.backgroundColor = color;
      control.prepend(swatch);
      walks.push({ segments: result.value.segments, color, control });
      row.append(control);
      details.textContent = 'Details';
      details.setAttribute('aria-label', 'Details for ' + route.name);
    }
    row.append(details);
    legend.append(row);
  });
  const unavailable = element('p', 'Some walk routes could not be loaded.', 'map-status');
  unavailable.hidden = walks.length === routes.length;
  if (walks.length) {
    const reset = element('button', 'Show all walks', 'walk-reset');
    reset.type = 'button';
    reset.disabled = true;
    routeMap = renderWalkMap(content, walks, [unavailable, reset, legend], reset);
  } else content.replaceChildren(unavailable, legend);
}

async function showDetail() {
  if (!library || loading) return;
  const hash = location.hash.slice(1);
  const [kind, value] = hash.split('=');
  routeMap?.remove();
  routeMap = undefined;
  if (!value || !['journal', 'walks', 'route'].includes(kind)) {
    if (detail.open) detail.close();
    return;
  }
  detailHash = hash;
  if (viewer.open) viewer.close();
  const content = byId('detail-content');
  const title = byId('detail-title');
  title.textContent = kind === 'journal' ? 'Journal' : 'Walk routes';
  content.replaceChildren(element('p', 'Loading…'));
  if (!detail.open) detail.showModal();
  try {
    if (kind === 'route') {
      const route = await get('/api/route/' + encodeURIComponent(value));
      if (location.hash.slice(1) !== hash || !detail.open) return;
      title.textContent = route.name;
      const download = element('a', 'Download original route');
      download.href = '/route-file/' + route.id;
      download.download = route.filename;
      const paragraph = element('p');
      paragraph.append(download);
      routeMap = renderWalkMap(content, [{ segments: route.segments, color: walkColor(0) }], [paragraph]);
      return;
    }
    const day = await loadDay(encodeURIComponent(value));
    if (location.hash.slice(1) !== hash || !detail.open) return;
    title.textContent += ' · ' + formatDay(value);
    if (kind === 'journal') {
      content.replaceChildren(...journalParagraphs(day.journal));
    } else if (day.routes.length === 1) {
      location.replace('#route=' + day.routes[0].id);
    } else if (day.routes.length) {
      await showDayWalks(content, day.routes, hash);
    } else {
      content.replaceChildren(element('p', 'No walks for this date.'));
    }
  } catch (error) {
    if (location.hash.slice(1) === hash) content.replaceChildren(element('p', error.message));
  }
}

document.querySelectorAll('nav button').forEach(button => button.addEventListener('click', () => {
  currentView = button.dataset.view;
  document.querySelectorAll('nav button').forEach(item => item.removeAttribute('aria-current'));
  button.setAttribute('aria-current', 'page');
  if (library) renderView();
  window.scrollTo(0, 0);
}));
select.addEventListener('change', () => jumpToMonth(select.selectedIndex));
sort.addEventListener('change', () => {
  localStorage.setItem('timeline-order', sort.value);
  if (library) renderView();
  window.scrollTo(0, 0);
});
window.addEventListener('scroll', () => {
  if (!scrollingFrame && !monthScrubber.hidden) {
    scrollingFrame = requestAnimationFrame(previewScrolledMonth);
  }
}, { passive: true });
monthRange.addEventListener('input', () => {
  const index = Number(monthRange.value);
  monthRange.setAttribute('aria-valuetext', monthLabel(months[index][0]));
  previewMonth(index);
});
monthRange.addEventListener('change', () => jumpToMonth(Number(monthRange.value)));
monthRange.addEventListener('pointerdown', () => {
  scrubbing = true;
  monthScrubber.classList.add('scrubbing');
});
function finishScrubbing() {
  if (!scrubbing) return;
  scrubbing = false;
  monthScrubber.classList.remove('scrubbing');
  monthRange.blur();
  revealMonthPreview();
}
window.addEventListener('pointerup', finishScrubbing);
window.addEventListener('pointercancel', finishScrubbing);
monthRange.addEventListener('pointermove', event => {
  if (scrubbing || event.pointerType !== 'mouse') return;
  const track = monthRange.getBoundingClientRect();
  const fraction = Math.max(0, Math.min(1, (event.clientY - track.top) / track.height));
  previewMonth(Math.round(fraction * (months.length - 1)));
});
monthRange.addEventListener('pointerleave', () => previewMonth(Number(monthRange.value)));
byId('photo-folders-button').addEventListener('click', () => {
  if (!library) return;
  const folders = new Set(library.days.flatMap(day => (day.photo_folders ?? []).map(row => row.folder)));
  const rows = [...folders].sort((a, b) => a.localeCompare(b)).map(folder => {
    const row = element('label', '', 'folder-row');
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.value = folder;
    checkbox.checked = !excludedFolders.has(folder);
    row.append(checkbox, element('span', folder));
    return row;
  });
  byId('folder-list').replaceChildren(...rows);
  byId('folder-search').value = '';
  byId('hide-whatsapp').checked = hideWhatsApp;
  photoFolders.returnValue = '';
  photoFolders.showModal();
});
byId('folder-search').addEventListener('input', event => {
  const match = event.currentTarget.value.toLowerCase();
  for (const row of byId('folder-list').children) {
    row.hidden = !row.textContent.toLowerCase().includes(match);
  }
});
for (const [id, checked] of [['select-folders', true], ['clear-folders', false]]) {
  byId(id).addEventListener('click', () => {
    for (const checkbox of photoFolders.querySelectorAll('#folder-list input')) checkbox.checked = checked;
  });
}
photoFolders.addEventListener('close', () => {
  if (photoFolders.returnValue !== 'apply') return;
  const keepMonth = select.value;
  for (const checkbox of photoFolders.querySelectorAll('#folder-list input')) {
    if (checkbox.checked) excludedFolders.delete(checkbox.value);
    else excludedFolders.add(checkbox.value);
  }
  hideWhatsApp = byId('hide-whatsapp').checked;
  localStorage.setItem('photo-folders', JSON.stringify({ excluded: [...excludedFolders], hideWhatsApp }));
  window.scrollTo(0, 0);
  renderView(keepMonth);
});
viewer.addEventListener('keydown', event => {
  if (event.target.tagName === 'VIDEO') return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    stepMedia(event.key === 'ArrowLeft' ? -1 : 1);
  }
});
viewer.addEventListener('close', () => {
  if (!viewer.open) stopViewerMedia();
});
byId('previous').onclick = () => stepMedia(-1);
byId('next').onclick = () => stepMedia(1);
detail.addEventListener('close', () => {
  if (detail.open) return;
  routeMap?.remove();
  routeMap = undefined;
  if (location.hash.slice(1) === detailHash) history.replaceState(null, '', location.pathname);
});
window.addEventListener('hashchange', showDetail);

const appearance = byId('appearance');
const themeMode = byId('theme-mode');
const darkMode = byId('dark-mode-button');
const colorFields = [
  [byId('theme-background'), '--surface', '#181d1b'],
  [byId('theme-text'), '--ink', '#e7ede8'],
  [byId('theme-accent'), '--green', '#9bd4b2'],
];
const fontField = byId('theme-font');
themeMode.value = localStorage.getItem('theme-mode') === 'dark' ? 'dark' : 'light';
const colorKey = input => themeMode.value === 'dark' ? input.id + '-dark' : input.id;

function loadPalette() {
  darkMode.setAttribute('aria-pressed', String(themeMode.value === 'dark'));
  for (const [input, , darkDefault] of colorFields) {
    const defaults = themeMode.value === 'dark' ? darkDefault : input.defaultValue;
    input.value = localStorage.getItem(colorKey(input)) ?? defaults;
  }
}

function applyAppearance() {
  const styles = document.documentElement.style;
  for (const [input, property] of colorFields) styles.setProperty(property, input.value);
  const [red, green, blue] = colorFields[0][0].value.slice(1).match(/../g).map(hex => parseInt(hex, 16));
  styles.colorScheme = red * 0.299 + green * 0.587 + blue * 0.114 < 128 ? 'dark' : 'light';
  const font = fontField.value.trim() || fontField.defaultValue;
  styles.setProperty('--font-family', `${CSS.escape(font)}, "DejaVu Sans Mono", monospace`);
}

for (const [input] of colorFields) {
  input.addEventListener('input', applyAppearance);
  input.addEventListener('change', () => localStorage.setItem(colorKey(input), input.value));
}
fontField.value = localStorage.getItem(fontField.id) ?? fontField.defaultValue;
fontField.addEventListener('input', applyAppearance);
fontField.addEventListener('change', () => localStorage.setItem(fontField.id, fontField.value));
function saveThemeMode() {
  localStorage.setItem(themeMode.id, themeMode.value);
  loadPalette();
  applyAppearance();
}

themeMode.addEventListener('change', saveThemeMode);
darkMode.addEventListener('click', () => {
  themeMode.value = themeMode.value === 'dark' ? 'light' : 'dark';
  saveThemeMode();
});
loadPalette();
applyAppearance();
byId('appearance-button').addEventListener('click', () => appearance.showModal());
byId('reset-appearance').addEventListener('click', () => {
  for (const [input] of colorFields) localStorage.removeItem(colorKey(input));
  localStorage.removeItem(fontField.id);
  fontField.value = fontField.defaultValue;
  loadPalette();
  applyAppearance();
});

byId('sync-photos').addEventListener('click', async event => {
  const button = event.currentTarget;
  const status = byId('sync-result');
  button.disabled = true;
  status.hidden = false;
  status.textContent = 'Contacting FolderSync…';
  try {
    const response = await fetch('/api/sync-photos', { method: 'POST' });
    status.textContent = (await response.json()).message;
  } catch {
    status.textContent = 'Could not contact FolderSync.';
  } finally {
    button.disabled = false;
  }
});

async function start() {
  loading = true;
  try {
    const summary = await get('/api/summary');
    if (summary.loading) {
      setTimeout(start, 1000);
      return;
    }
    library = summary;
    renderView();
    loading = false;
    showDetail();
  } catch {
    byId('status').textContent = 'Could not load the timeline. Retrying…';
    setTimeout(start, 3000);
  }
}
start();
