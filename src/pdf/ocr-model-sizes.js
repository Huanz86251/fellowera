// Compressed 4.0.0_best_int payload sizes. Both cache hits and chunked
// network responses can omit Content-Length. Tests check the installed data.
export const ocrModelBytes = Object.freeze({
  eng: 2952873, chi_sim: 1718768, chi_tra: 1656239, fra: 707406, spa: 2100190,
  jpn: 2030256, kor: 1572336, ara: 1661906, hin: 1389692, rus: 2679598,
  deu: 1333102, por: 1392239, vie: 1423003, tha: 896631, ben: 1373429,
  tam: 1446167, ukr: 2114206, ita: 1660998, tur: 2141291, pol: 2642356,
  heb: 580576, fas: 424507, urd: 1023740, fil: 1506936, msa: 1177136,
  ind: 1194182, nld: 3005696, swa: 1094930, khm: 1064461, mya: 2691297,
  ell: 1324749, kat: 1088063, hye: 1620716, amh: 2366946, sin: 1138317,
  jpn_vert: 2022755,
});

// Servers can send the same model with HTTP Content-Encoding: gzip.
export const ocrDecodedBytes = Object.freeze({
  eng: 5199098, chi_sim: 2471033, chi_tra: 2368636, fra: 1248107, spa: 3379457,
  jpn: 3039374, kor: 2208378, ara: 2495395, hin: 1651097, rus: 5053706,
  deu: 2070514, por: 2422444, vie: 1667949, tha: 1072730, ben: 1789844,
  tam: 3353494, ukr: 4365622, ita: 3126172, tur: 4680866, pol: 5426310,
  heb: 1074644, fas: 561300, urd: 1398774, fil: 2509475, msa: 1747809,
  ind: 1776253, nld: 6065224, swa: 2167699, khm: 1446926, mya: 4640601,
  ell: 2121037, kat: 2524777, hye: 3594205, amh: 5470118, sin: 1727461,
  jpn_vert: 3040074,
});
