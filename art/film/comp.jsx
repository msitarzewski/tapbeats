// EffectCraft assembly: picture, soundtrack, words, end card, a little film grain.
// comp.sh replaces @FORMAT@ and @CACHE@ and runs it once for each cut.
var FORMAT = '@FORMAT@', CACHE = '@CACHE@';
var tall = FORMAT === 'tall';
var W = tall ? 1080 : 1920, H = tall ? 1920 : 1080, LEN = 26, FPS = 30;
var BONE = [0.945, 0.925, 0.894];
var BEAT = 60 / 108, T0 = 2, LEAD = 3.5 / FPS;
function at(b) { return T0 + b * BEAT; }
function cut(b) { return Math.ceil((at(b) - LEAD) * FPS - 1e-6) / FPS + 1 / FPS; }   // film.py's cuts, slipped with the picture

var comp = app.project.items.addComp('TapBeats ' + FORMAT, W, H, 1, LEN, FPS);
var seq = new ImportOptions(new File(CACHE + '/seq-' + FORMAT + '/0000.png'));
seq.sequence = true;
var shots = app.project.importFile(seq);
shots.mainSource.conformFrameRate = FPS;
var picture = comp.layers.add(shots);
picture.property('Scale').setValue([100 * W / shots.width, 100 * H / shots.height]);   // the tall frames are rendered at 80%
comp.layers.add(app.project.importFile(new ImportOptions(new File(CACHE + '/master.wav'))));

function words(text, x, y, size, style, from, to, opt) {
  opt = opt || {};
  var layer = comp.layers.addText(text);
  var prop = layer.property('Source Text'), doc = prop.value;
  doc.font = 'Inter-' + style;
  doc.fontSize = size;
  doc.fillColor = BONE;
  doc.tracking = opt.tracking === undefined ? -20 : opt.tracking;
  doc.leading = size * 1.12;
  doc.justification = opt.centre ? ParagraphJustification.CENTER_JUSTIFY : ParagraphJustification.LEFT_JUSTIFY;
  prop.setValue(doc);
  layer.property('Position').setValue([x, y]);
  layer.inPoint = from;
  layer.outPoint = to;
  var o = layer.property('Opacity'), top = opt.opacity || 100, rise = opt.rise || 0.35;
  o.setValueAtTime(from, 0);
  o.setValueAtTime(from + rise, top);
  if (to < LEN) {
    o.setValueAtTime(to - (opt.fall || 0.2), top);
    o.setValueAtTime(to, 0);
  }
  return layer;
}

if (tall) {
  var X = 84, Y = 300, S = 84;
  words('Tap something.', X, Y, 104, 'SemiBold', 0.3, at(0) + 2 / FPS, { fall: 2 / FPS, rise: 0.5, tracking: -34 });
  words('Every object has\rits own sound.', X, Y, S, 'SemiBold', cut(2) + 0.1, cut(5.4), { tracking: -30 });
  words('A mug.', X, Y, S, 'SemiBold', cut(5.4), cut(8.3), { tracking: -30, rise: 0.2 });
  words('A glass.', X, Y, S, 'SemiBold', cut(8.3), cut(12), { tracking: -30, rise: 0.2 });
  words('It finds your loop.', X, Y - 60, S, 'SemiBold', cut(12) + 0.2, cut(20), { tracking: -30 });
  words('Then a band joins,\rmade from your glass.', X, Y - 80, S, 'SemiBold', cut(20) + 0.2, cut(28), { tracking: -30 });
  words('TapBeats', W / 2, 1218, 112, 'SemiBold', at(36) + 0.95, LEN, { centre: true, rise: 0.6, tracking: -36 });
  words('tapbeats.zerologic.com', W / 2, 1306, 46, 'Medium', at(36) + 1.35, LEN, { centre: true, rise: 0.6, opacity: 78, tracking: -8 });
} else {
  words('Tap something.', 120, 196, 92, 'SemiBold', 0.3, at(0) + 2 / FPS, { fall: 2 / FPS, rise: 0.5, tracking: -34 });
  var label = { opacity: 86, rise: 0.25, tracking: -8 };
  words('A table', 120, 130, 40, 'Medium', cut(2) + 0.1, cut(5.4), label);
  words('A mug', 120, 130, 40, 'Medium', cut(5.4), cut(8.3), label);
  words('A glass', 120, 130, 40, 'Medium', cut(8.3), cut(12), label);
  words('Your loop', 120, 130, 40, 'Medium', cut(12), cut(20), label);
  words('A band, made\rfrom your glass', 120, 130, 40, 'Medium', cut(20) + 0.2, cut(28), label);
  words('TapBeats', W / 2, 760, 96, 'SemiBold', at(36) + 0.95, LEN, { centre: true, rise: 0.6, tracking: -36 });
  words('tapbeats.zerologic.com', W / 2, 832, 36, 'Medium', at(36) + 1.35, LEN, { centre: true, rise: 0.6, opacity: 78, tracking: -4 });
}

// Grain over everything: it hides banding in the dark wall and the denoiser's smoothness
var grain = comp.layers.addSolid([0, 0, 0], 'Grain', W, H, 1, LEN);
grain.adjustmentLayer = true;
var noise = grain.property('Effects').addProperty('ADBE Noise');
noise.property(1).setValue(2.2);
noise.property(2).setValue(0);
grain.property('Opacity').setValue(100);
writeLn(comp.name + ': ' + comp.numLayers + ' layers, footage ' + shots.duration + ' s');
