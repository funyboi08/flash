const $ = (id) => document.getElementById(id);
flash.on('phone', (p) => { $('who').textContent = `“${p.name}” wants to connect`; });
let call = 'pair-answer';
flash.on('question', (q) => {
  call = 'direct-answer';
  $('who').textContent = q.title;
  $('what').textContent = q.text;
  $('yes').textContent = q.yes;
  $('no').textContent = q.no;
});
$('no').onclick = () => flash.call(call, false);
$('yes').onclick = () => flash.call(call, true);
