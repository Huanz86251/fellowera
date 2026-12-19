export const spellingDirectory = 'latex/runtime/spelling';
export const hunspellDirectory = 'hunspell-0.3.0';
export const defaultSpellingLanguage = 'en-US';

const affix = '8ae1f19d4840d957728ad90555d5a8dff6cc5c046279c95ff0c00fc0a0136c7b';
export const spellingDictionaries = {
  'de': {
    folder: 'de-3.0.0', package: 'dictionary-de', label: 'Deutsch',
    bytes: { aff: 19199, dic: 1118194 },
    aff: '57fdd1b16aac2131003c91e0cf2a488becb970382a402a9ce089307301cb3ef0',
    dic: 'b5c781a0cf6f285fb6b9b8ab02fbea104b987104a1efdda8a835837e89e3ec77',
  },
  'en-US': {
    folder: 'en-us-4.0.0', package: 'dictionary-en', aff: affix,
    bytes: { aff: 3086, dic: 551762 },
    dic: 'f0b1a234bd178bdd01875b2a392a9647f888b8fe879f79c52aae62c2759b3647',
  },
  'en-GB': {
    folder: 'en-gb-3.0.0', package: 'dictionary-en-gb', aff: affix,
    bytes: { aff: 3086, dic: 552106 },
    dic: '869fe17ba4ee4b5401c60a666ee2d6a3dcc237f460b7294435df1cc6a799aa57',
  },
  'es': {
    folder: 'es-4.0.0', package: 'dictionary-es', label: 'Español',
    bytes: { aff: 167135, dic: 706202 },
    aff: '892039d59db11d747061b81c3a92a52d48ba0e055b5835af1943cbd3c2fba85b',
    dic: '907f786a8ceb3456722b20ad91dd4dbe99c5c16e45015ea63155e36f26b06d2c',
  },
  'fr': {
    folder: 'fr-3.0.0', package: 'dictionary-fr', label: 'Français',
    bytes: { aff: 199870, dic: 1229133 },
    aff: '05a735d34c912e4e381ff08ee7c747923ccf5cf9dca81d8467982fa1ca51c2b7',
    dic: '984e933237bc1224a48f42828233be9b03228260ef67aa8e2bdddcd03a26230d',
  },
  'it': {
    folder: 'it-2.0.0', package: 'dictionary-it', label: 'Italiano',
    bytes: { aff: 70020, dic: 1295754 },
    aff: '5770cd3e16d494c045b4a9a4a9fcd7962577e642d0384a7129c020a12cdd2c79',
    dic: 'b1348fbdb6f441ea9dd7e33b2cfcb96ead39ccd5e48bf894972774cd5aa86abb',
  },
  'nl': {
    folder: 'nl-2.0.0', package: 'dictionary-nl', label: 'Nederlands',
    bytes: { aff: 46732, dic: 2489166 },
    aff: 'b430d9cf5f4170d9e5072397927e1402b34aa877d1f4c8fbc00dab6370d87312',
    dic: 'be192fdc36efd39dde0fb9a5a113143e0a906782e81ed68a74a710edced378d0',
  },
  'pl': {
    folder: 'pl-2.0.0', package: 'dictionary-pl', label: 'Polski',
    bytes: { aff: 268824, dic: 4683579 },
    aff: 'de7b54a8fa37562d58b481cf3d87a63e3dcc2d74021f6403eb0e4f5df9ecc225',
    dic: '74b6155391025419967c26913541b55b36d58e80b1028037d4a0b8ddcb18d0b7',
  },
  'pt-BR': {
    folder: 'pt-br-4.0.0', package: 'dictionary-pt', label: 'Português (Brasil)',
    bytes: { aff: 979789, dic: 4477692 },
    aff: 'a9f3621b94eb4d6838474bf9982027758e77dcb248815f49409b1a4a477dbd27',
    dic: '32e2edd83541d58613bcc83ef731a79aadf85ed57e977a16c6b5f711a7a36cee',
  },
  'pt-PT': {
    folder: 'pt-pt-2.0.0', package: 'dictionary-pt-pt', label: 'Português (Portugal)',
    bytes: { aff: 95089, dic: 1475328 },
    aff: '975a209fcc892cb382fa5f34a28c391a39668661ce373ae071287809c5fcae24',
    dic: 'fcac21564163586df74ba88cde362bb75560548b35bcaa780558c8f97f43de04',
  },
  'ru': {
    folder: 'ru-3.0.0', package: 'dictionary-ru', label: 'Русский',
    bytes: { aff: 71236, dic: 3473191 },
    aff: '38ce7d4af78e211e9bafe4bf7e3d6a2c420591136cb738ec6648f8fdf6524cd7',
    dic: 'f6047416a0204adbecf3a451b874ec8a97ee37e2cbc714466ef04d8dbcc0d6fc',
  },
};
