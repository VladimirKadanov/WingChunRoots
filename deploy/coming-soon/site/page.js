// Pressing the button, or a person in the tree, inks that person's line back to the root.
// Without this script the page shows one traced line and no button.
const trees = [...document.querySelectorAll('.tree')];
const panel = document.querySelector('.trace');
const status = panel.querySelector('[role=status]');
const words = ['no', 'one', 'two', 'three', 'four', 'five'];

function trace(tree, person) {
  const line = new Set();
  for (let id = person; id; ) {
    const link = tree.querySelector(`[data-id="${id}"]`);
    if (!link) break;
    line.add(id);
    id = link.dataset.parent;
  }
  tree.classList.remove('moving');
  for (const part of tree.querySelectorAll('.on')) part.classList.remove('on');
  tree.getBoundingClientRect(); // start the inking from an empty line
  tree.classList.add('moving');
  for (const part of tree.querySelectorAll('[data-id], [data-person]')) {
    part.classList.toggle('on', line.has(part.dataset.id ?? part.dataset.person));
  }
  status.textContent = `${line.size === 1 ? 'One link' : `${words[line.size][0].toUpperCase()}${words[line.size].slice(1)} links`} back to the root`;
}

for (const tree of trees) {
  tree.classList.add('can-trace');
  for (const link of tree.querySelectorAll('[data-gen]')) link.style.setProperty('--gen', link.dataset.gen);
  tree.addEventListener('click', (event) => {
    const person = event.target.closest('[data-person]');
    if (person) trace(tree, person.dataset.person);
  });
}

panel.hidden = false;
panel.querySelector('button').addEventListener('click', () => {
  const tree = trees.find((one) => one.getBoundingClientRect().width > 0);
  // The open ends hang from the last generation; step through it so that neighbours do not follow.
  const last = Math.max(...[...tree.querySelectorAll('[data-gen]')].map((link) => Number(link.dataset.gen)));
  const ends = [...tree.querySelectorAll(`[data-gen="${last}"]`)].map((link) => link.dataset.id);
  const now = ends.findIndex((id) => tree.querySelector(`[data-person="${id}"].on`));
  trace(tree, ends[(now + 5) % ends.length]);
});
