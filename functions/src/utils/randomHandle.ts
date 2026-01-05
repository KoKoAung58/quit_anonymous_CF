const ADJECTIVES = [
  'Silent', 'Brave', 'Steady', 'Wise', 'Gentle', 'Strong', 'Quiet', 'Bold',
  'Calm', 'Noble', 'Swift', 'Fierce', 'Kind', 'Proud', 'Free', 'Bright',
  'Loyal', 'True', 'Pure', 'Wild', 'Sharp', 'Keen', 'Quick', 'Firm'
];

const ANIMALS = [
  'Phoenix', 'Owl', 'Eagle', 'Wolf', 'Bear', 'Lion', 'Tiger', 'Falcon',
  'Hawk', 'Raven', 'Dragon', 'Fox', 'Deer', 'Leopard', 'Panther', 'Lynx',
  'Crane', 'Otter', 'Badger', 'Cobra', 'Jaguar', 'Puma', 'Cheetah', 'Stallion'
];

export function generateRandomHandle(): string {
  const adjective = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const animal = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
  const number = Math.floor(Math.random() * 99) + 1;
  return `${adjective}${animal}${number}`;
}
