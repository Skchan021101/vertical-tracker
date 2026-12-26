// Event timeline under the replay: contact and flight shaded as bands, a
// tick for each event (tap to jump there), and a playhead. Times are real
// seconds; frame indices are positions in the frames array.

const EVENTS = [
  ['penultimateFrame', 'tPenultimate', 'Penultimate', 'Pen.'],
  ['plantFrame', 'tPlant', 'Plant contact', 'Plant'],
  ['lowestFrame', 'tLowest', 'Lowest point', 'Low'],
  ['takeoffFrame', 'tTakeoff', 'Takeoff', 'Takeoff'],
  ['peakFrame', 'tPeak', 'Peak', 'Peak'],
  ['landingFrame', 'tLanding', 'Landing', 'Land'],
];

export class EventTimeline {
  // events: analysis events; onSeek(frameIndex)
  constructor(root, frames, events, onSeek) {
    this.root = root;
    this.frames = frames;
    this.t0 = frames[0].t;
    this.span = Math.max(1e-6, frames[frames.length - 1].t - this.t0);
    const pos = (t) => `${(((t - this.t0) / this.span) * 100).toFixed(3)}%`;
    const band = (a, b, cls, label) => (a != null && b != null
      ? `<div class="tl-band ${cls}" style="left:${pos(a)};width:${(((b - a) / this.span) * 100).toFixed(3)}%" title="${label}"></div>` : '');
    const ticks = EVENTS.filter(([f, t]) => events[f] != null && events[t] != null);
    root.className = 'timeline';
    root.innerHTML = `
      <div class="tl-track" role="presentation">
        ${band(events.tPlant, events.tTakeoff, 'contact', 'Plant contact')}
        ${band(events.tTakeoff, events.tLanding, 'flight', 'Flight')}
        <div class="tl-head" aria-hidden="true"></div>
      </div>
      <div class="tl-ticks">
        ${ticks.map(([f, t, name, short]) => `
          <button type="button" class="tl-tick" style="left:${pos(events[t])}" data-frame="${events[f]}"
            aria-label="${name}, ${(events[t] - this.t0).toFixed(3)} s">
            <span class="tl-mark"></span><span class="tl-label">${short}</span>
          </button>`).join('')}
      </div>`;
    this.head = root.querySelector('.tl-head');
    root.querySelectorAll('.tl-tick').forEach((b) => b.addEventListener('click', () => onSeek(+b.dataset.frame)));
    const track = root.querySelector('.tl-track');
    const seekAt = (e) => {
      const r = track.getBoundingClientRect();
      const t = this.t0 + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * this.span;
      let best = 0;
      for (let i = 1; i < frames.length; i++) if (Math.abs(frames[i].t - t) < Math.abs(frames[best].t - t)) best = i;
      onSeek(best);
    };
    track.addEventListener('pointerdown', (e) => { track.setPointerCapture(e.pointerId); seekAt(e); });
    track.addEventListener('pointermove', (e) => { if (track.hasPointerCapture(e.pointerId)) seekAt(e); });
    this.ro = new ResizeObserver(() => this.layoutLabels());
    this.ro.observe(root);
  }

  // Events close together (plant, lowest point, takeoff) would print their
  // labels on top of each other: put each label in the first of three rows
  // where it clears the one before it.
  layoutLabels() {
    const ends = [-Infinity, -Infinity, -Infinity];
    let rows = 1;
    for (const b of this.root.querySelectorAll('.tl-tick')) {
      b.style.setProperty('--row', 0);
      const r = b.getBoundingClientRect();
      let row = ends.findIndex((e) => r.left >= e + 4);
      if (row < 0) row = ends.indexOf(Math.min(...ends));
      ends[row] = r.right;
      b.style.setProperty('--row', row);
      rows = Math.max(rows, row + 1);
    }
    this.root.querySelector('.tl-ticks').style.height = `${20 + rows * 15}px`;
  }

  destroy() {
    this.ro.disconnect();
  }

  setFrame(idx) {
    this.head.style.left = `${(((this.frames[idx].t - this.t0) / this.span) * 100).toFixed(3)}%`;
  }
}
