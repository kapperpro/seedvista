const isCalm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** Loads the pictures that only those need who get that far. */
function load(images) {
  for (const image of images) {
    if (image.dataset.srcset) image.srcset = image.dataset.srcset;
    if (image.dataset.src) image.src = image.dataset.src;
    delete image.dataset.src;
    delete image.dataset.srcset;
  }
}

/** Calls back once, when an element comes into view. */
function once(element, callback, options) {
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    callback();
  }, options);
  observer.observe(element);
}

/** Returns a function that sets where to go, and draws every step on the way there. */
function glide(draw) {
  let [now, goal, last, frame] = [0, 0, 0, 0];
  const step = time => {
    const passed = Math.min(50, time - last);
    last = time;
    now += (goal - now) * (1 - Math.exp(-passed / 90));
    if (Math.abs(goal - now) < 0.002) now = goal;
    draw(now);
    frame = now === goal ? 0 : requestAnimationFrame(step);
  };
  draw(0);
  return next => {
    goal = next;
    if (isCalm) draw(now = goal);
    else if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(step);
    }
  };
}

/** Arrow keys would take hundreds of steps. */
function useKeys(input) {
  input.addEventListener('keydown', event => {
    const way = { ArrowRight: 0.5, ArrowUp: 0.5, ArrowLeft: -0.5, ArrowDown: -0.5 }[event.key];
    if (!way) return;
    event.preventDefault();
    input.value = Number(input.value) + way;
    input.dispatchEvent(new Event('input'));
  });
}

// Everything that appears as it comes into view, one after the other where several are next to each other.
{
  const observer = new IntersectionObserver(entries => {
    entries.filter(entry => entry.isIntersecting).forEach(({ target }, i) => {
      target.style.setProperty('--wait', `${i * 0.09}s`);
      target.classList.add('in');
      observer.unobserve(target);
    });
  }, { rootMargin: '0px 0px -8% 0px' });
  document.querySelectorAll('.reveal').forEach(element => observer.observe(element));
}

// The app in 3D and in 2D.
{
  const images = document.querySelectorAll('#screens img');
  const buttons = document.querySelectorAll('.switch button');
  buttons.forEach((button, i) => button.addEventListener('click', () => {
    images.forEach((image, j) => image.classList.toggle('on', i === j));
    buttons.forEach((other, j) => other.setAttribute('aria-pressed', String(i === j)));
  }));
}

// Zooms the map out. Each picture shows a larger piece around the same place, so that they fit into each other.
{
  const WIDTH = 800;
  const RATIO = 1.82;
  const map = document.getElementById('map');
  const images = [...map.querySelectorAll('img')];
  const range = document.getElementById('range');
  const blocks = document.getElementById('blocks');
  const go = glide(p => {
    images.forEach((image, i) => {
      const away = i - p;
      image.style.visibility = away > -1 && away < 1 ? 'visible' : 'hidden';
      image.style.transform = `scale(${RATIO ** away})`;
      // The finer picture lies on top and fades into the one around it.
      image.style.opacity = away < 0 ? 1 + away : 1;
      image.style.zIndex = images.length - i;
    });
    const width = WIDTH * RATIO ** p;
    const step = width < 2000 ? 10 : width < 10000 ? 100 : 1000;
    blocks.textContent = (Math.round(width / step) * step).toLocaleString('en-US');
    range.style.setProperty('--p', p / 6);
  });
  const set = value => {
    go(value);
    range.setAttribute('aria-valuetext', `${Math.round(WIDTH * RATIO ** value).toLocaleString('en-US')} blocks across`);
  };
  let isTouched = false;
  range.addEventListener('input', () => {
    isTouched = true;
    set(Number(range.value));
  });
  for (const event of ['pointerdown', 'keydown']) range.addEventListener(event, () => { isTouched = true; });
  useKeys(range);
  once(map, () => load(images), { rootMargin: '800px' });
  // Shows once by itself what the slider does.
  once(map, async () => {
    if (isCalm) return;
    load(images);
    await Promise.all(images.map(image => image.decode().catch(() => {})));
    const start = performance.now();
    const play = time => {
      if (isTouched) return;
      const t = clamp((time - start - 400) / 5000, 0, 1);
      range.value = 6 * (t * t * (3 - 2 * t));
      set(Number(range.value));
      if (t < 1) requestAnimationFrame(play);
    };
    requestAnimationFrame(play);
  }, { threshold: 0.6 });
}

// Cuts the world deeper and deeper while the page scrolls. The slider scrolls the page, too.
{
  const HEIGHTS = [130, 70, 45, 20, -5, -22, -38];
  const FOUND = [
    'The coast below the snow ring', 'The mountains are gone, their caves lie open', 'A mineshaft under the bay', 'More mineshafts, further down',
    'Trial chambers', 'An ancient city', 'Mineshafts, trial chambers and the ancient city in one cut',
  ];
  const cut = document.getElementById('cut');
  const stage = cut.querySelector('.stage');
  const images = [...document.querySelectorAll('#layers img')];
  const range = document.getElementById('depth');
  const height = document.getElementById('height');
  const found = document.getElementById('found');
  // Every picture stays for a while before the next one comes.
  const hold = p => Math.floor(p) + clamp((p % 1 - 0.3) / 0.4, 0, 1);
  const go = glide(p => {
    const shown = hold(p);
    const [i, part] = [Math.floor(shown), shown % 1];
    images.forEach((image, j) => {
      image.style.visibility = j === i || (j === i + 1 && part > 0) ? 'visible' : 'hidden';
      image.style.opacity = j === i ? 1 : part;
    });
    height.textContent = shown === 0 ? 'Uncut' : `Y ${Math.round(HEIGHTS[i] + ((HEIGHTS[i + 1] ?? 0) - HEIGHTS[i]) * part)}`.replace('-', '\u2212');
    found.textContent = FOUND[Math.round(shown)];
    range.style.setProperty('--p', p / 6);
  });
  const set = value => {
    go(value);
    const i = Math.round(hold(value));
    range.setAttribute('aria-valuetext', i === 0 ? 'Uncut' : `Height ${HEIGHTS[i]}: ${FOUND[i]}`);
  };
  const length = () => cut.offsetHeight - stage.offsetHeight;
  cut.classList.add('live');
  const follow = () => {
    const value = clamp(-cut.getBoundingClientRect().top / length(), 0, 1) * 6;
    range.value = value;
    set(value);
  };
  addEventListener('scroll', follow, { passive: true });
  addEventListener('resize', follow);
  follow();
  range.addEventListener('input', () => {
    scrollTo({ top: cut.getBoundingClientRect().top + scrollY + (Number(range.value) / 6) * length(), behavior: 'instant' });
  });
  useKeys(range);
  once(cut, () => load(images), { rootMargin: '1200px' });
}
