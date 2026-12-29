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

// The other pictures are only loaded by those who use the slider.
const load = () => images.forEach(image => { if (image.dataset.src && !image.src) image.src = image.dataset.src; });
for (const event of ['pointerenter', 'focus', 'input']) range.addEventListener(event, load, { once: true });
