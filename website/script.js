// Zooms the map in and out.
const widths = ['800', '2,600', '8,700', '29,000'];
const range = document.getElementById('range');
const images = document.querySelectorAll('#map img');
const label = document.querySelector('#scale strong');

range.addEventListener('input', () => {
  const step = Number(range.value);
  images.forEach((image, i) => {
    image.classList.toggle('on', i === step);
    // What is zoomed past shrinks to where it lies in the next picture.
    image.classList.toggle('past', i < step);
  });
  label.textContent = widths[step];
});

// So that the slider never shows an empty picture.
range.addEventListener('pointerenter', () => images.forEach(image => { image.loading = 'eager'; }), { once: true });
range.addEventListener('focus', () => images.forEach(image => { image.loading = 'eager'; }), { once: true });
