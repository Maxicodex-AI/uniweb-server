// TO CONFIRM: this is a common Nigerian university scale.
// Change the bands to match your university. Nothing else needs editing.
const BANDS = [
  { grade: 'A', min: 70 },
  { grade: 'B', min: 60 },
  { grade: 'C', min: 50 },
  { grade: 'D', min: 45 },
  { grade: 'E', min: 40 },
  { grade: 'F', min: 0 },
];

function gradeFor(percent) {
  const p = Math.max(0, Math.min(100, Number(percent) || 0));
  return BANDS.find(b => p >= b.min).grade;
}

module.exports = { BANDS, gradeFor };