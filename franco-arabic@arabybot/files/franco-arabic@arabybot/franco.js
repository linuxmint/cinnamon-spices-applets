/*!
 * franco-arabic: Franco (Arabizi, Arabish) to Arabic script. MIT licence, ArabyBot, https://arabybot.com/tools/franco-to-arabic
 * Word list: hand-written colloquial words by ArabyBot plus Arabic subtitle word frequencies by Hermit Dave (CC BY-SA 4.0).
 */
(function (root, make) {
  if (typeof module === 'object' && module.exports) { module.exports = make(); } else { root.FrancoArabic = make(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // What each Latin piece can stand for: [Arabic, cost]. Lower cost = more usual.
  var C = {
    b: [['ب', 0]], p: [['ب', .2]], t: [['ت', 0], ['ط', .8]], th: [['ث', .2], ['ذ', .8], ['ت', 1.2]], g: [['ج', .1], ['غ', 1.6], ['ق', 1.6]],
    j: [['ج', 0]], '7': [['ح', 0], ['خ', 1.8]], "7'": [['خ', 0]], h: [['ه', .25], ['ح', .55]], kh: [['خ', 0]], '5': [['خ', 0]], x: [['كس', .3], ['خ', .8]],
    d: [['د', .1], ['ض', .7], ['ذ', 1.1]], dh: [['ذ', .2], ['ض', .4], ['ظ', .5]], r: [['ر', 0]], z: [['ز', .1], ['ذ', .8], ['ظ', .8]],
    s: [['س', .1], ['ص', .5], ['ث', 1.3]], sh: [['ش', 0]], $: [['ش', .2]], ch: [['ش', .3], ['تش', .6]], '4': [['ش', .4], ['ذ', 1.2]], '9': [['ص', .3], ['ق', .4]],
    "9'": [['ض', 0]], '6': [['ط', 0]], "6'": [['ظ', 0]], '3': [['ع', 0]], "3'": [['غ', 0]], gh: [['غ', 0]], '8': [['غ', .4], ['ق', .5]],
    f: [['ف', 0]], v: [['ف', .2]], q: [['ق', 0]], k: [['ك', .1], ['ق', .9]], c: [['ك', .3], ['س', .6]], ck: [['ك', .2]], l: [['ل', 0]], m: [['م', 0]], n: [['ن', 0]],
    '2': [['أ', .15], ['ء', .3], ['ق', .35], ['ئ', .3], ['ؤ', .4], ['إ', .3], ['ا', .5], ['آ', .5]],
    '2a': [['قا', .5], ['آ', .3], ['أ', .2]], w: [['و', .1]], y: [['ي', .1]], "'": [['', .1], ['ء', .5], ['ع', .6]],
    a: [['', .35], ['ا', .45], ['أ', .8]], aa: [['ا', .1], ['آ', .5]], ah: [['اه', .5]], e: [['', .25], ['ي', .6], ['ا', 1.1]], ee: [['ي', .1]], ii: [['ي', .1]],
    i: [['', .4], ['ي', .35]], ea: [['ي', .4], ['يا', .7]], ie: [['ي', .3], ['يي', .9]], o: [['', .4], ['و', .4]], oo: [['و', .1]], ou: [['و', .1], ['', .8]], u: [['', .4], ['و', .4]], uu: [['و', .1]],
    ei: [['ي', .2], ['اي', .5]], ey: [['ي', .2], ['اي', .6]], ay: [['ي', .2], ['اي', .4], ['ائ', .6]], ai: [['ي', .2], ['اي', .4], ['ائ', .7]], au: [['و', .2], ['او', .4]], aw: [['و', .2], ['او', .4]], ow: [['و', .2]],
    aye: [['اي', .2], ['ائ', .5]], ayi: [['اي', .3], ['ائ', .4]], a2e: [['ائ', .2], ['اق', .4]], a2i: [['ائ', .2], ['اق', .4]]
  };
  var START = {
    a: [['ا', .1], ['أ', .05], ['آ', .5], ['ع', 1.5], ['إ', 1]], aa: [['آ', .1], ['ا', .3]], e: [['ا', .1], ['إ', .05], ['أ', .5], ['ع', 1.6]], i: [['ا', .1], ['إ', .05], ['ي', 1]], ee: [['اي', .4], ['إي', .1]],
    o: [['أ', .1], ['ا', .15], ['أو', .4], ['ع', 1.6]], ou: [['أو', .2], ['أ', .4], ['ا', .4]], oo: [['أو', .2], ['ا', .6]], u: [['أ', .1], ['ا', .2]], ay: [['أي', .1], ['اي', .2], ['آي', .7]], ai: [['أي', .1], ['إي', .5]],
    ei: [['إي', .1], ['أي', .4]], ey: [['إي', .1], ['أي', .3]], aw: [['أو', .1], ['او', .2]], au: [['أو', .1]], '2': [['أ', .05], ['إ', .45], ['ق', .3], ['ا', .35], ['آ', .5]], '2a': [['أ', 0], ['آ', .2], ['قا', .5]], y: [['ي', 0], ['إ', 1.5]]
  };
  var END = {
    a: [['ا', .15], ['ة', .15], ['ى', .25], ['ه', .5], ['اء', .8], ['', 1.4]], ah: [['ة', .1], ['ه', .3], ['اه', .2]], aa: [['ا', .1], ['اء', .4], ['اه', .6]], e: [['ي', .55], ['ة', .3], ['ه', .5], ['', 1]], eh: [['ة', .2], ['ه', .2], ['يه', .2]],
    i: [['ي', .05], ['ى', .7]], y: [['ي', .05]], ee: [['ي', .05], ['يه', .5]], ie: [['ي', .2], ['ية', .5]], o: [['و', .15], ['ه', .3], ['وا', .35], ['', 1.4]], oh: [['ه', .15], ['وه', .3]], u: [['و', .1], ['وا', .25], ['ه', .5]],
    ou: [['و', .1], ['وا', .15]], oo: [['و', .1], ['وا', .1], ['وه', .3]], uh: [['ه', .2], ['وه', .3]], ia: [['ية', .1], ['يا', .15]], ya: [['ية', .1], ['يا', .15]], eya: [['ية', .05], ['يا', .4]], iya: [['ية', .05], ['يا', .4]], yya: [['ية', .05]],
    "a'": [['اء', .1], ['ع', .5]], a2: [['اء', .15], ['أ', .3], ['اق', .4], ['ق', .5]], an: [['ان', .3], ['ا', 1.9], ['ن', .4]], '2': [['ء', .2], ['ق', .25], ['أ', .3], ['ئ', .5]], h: [['ه', .15], ['ح', .7], ['ة', .5]], w: [['و', .1], ['وا', .8]]
  };
  // Words glued to the front and the back of another word.
  var PRE = [['', '', 0], ['w', 'و', .5], ['we', 'و', .4], ['wa', 'و', .4], ['wi', 'و', .5], ['el', 'ال', .15], ['al', 'ال', .25], ['il', 'ال', .15], ['l', 'ال', .9], ['el-', 'ال', 0], ['al-', 'ال', 0], ['il-', 'ال', 0],
    ['wel', 'وال', .3], ['wal', 'وال', .35], ['wil', 'وال', .3], ['bel', 'بال', .3], ['bil', 'بال', .3], ['bal', 'بال', .5], ['lel', 'لل', .2], ['lil', 'لل', .2], ['fel', 'في ال', .25], ['fil', 'في ال', .25], ['3al', 'عال', .25], ['3l', 'عال', .5], ['mel', 'من ال', .5], ['mil', 'من ال', .5], ['hal', 'هال', .8], ['kal', 'كال', .8],
    ['b', 'ب', .45], ['be', 'ب', .35], ['bi', 'ب', .35], ['ba', 'ب', .4], ['l', 'ل', .8], ['le', 'ل', .5], ['li', 'ل', .5], ['ha', 'ه', .4], ['h', 'ه', .55], ['7a', 'ه', .45], ['7', 'ه', .8], ['f', 'ف', .9], ['fa', 'ف', .6], ['wb', 'وب', .7], ['web', 'وب', .6], ['wbe', 'وب', .6], ['weba', 'وب', .7], ['wha', 'وه', .7], ['weha', 'وه', .6], ['ma', 'م', .6], ['m', 'م', .8], ['mab', 'مب', .5], ['mat', 'مت', .6], ['may', 'مي', .6]];
  var SUF = [['y', 'ي', .3], ['i', 'ي', .3], ['ee', 'ي', .4], ['ak', 'ك', .3], ['ek', 'ك', .3], ['ik', 'ك', .4], ['k', 'ك', .4], ['ok', 'ك', .6], ['eky', 'كي', .3], ['iki', 'كي', .3], ['ki', 'كي', .4], ['o', 'ه', .4], ['oh', 'ه', .3], ['u', 'ه', .5], ['h', 'ه', .6], ['uh', 'ه', .4], ['ha', 'ها', .25], ['na', 'نا', .3], ['hom', 'هم', .2], ['hum', 'هم', .2], ['ko', 'كو', .4], ['kom', 'كم', .3], ['kum', 'كم', .3],
    ['ny', 'ني', .35], ['ni', 'ني', .35], ['any', 'ني', .4], ['ani', 'ني', .4], ['sh', 'ش', .5], ['esh', 'ش', .45], ['ish', 'ش', .45], ['een', 'ين', .4], ['in', 'ين', .5], ['en', 'ين', .7], ['at', 'ات', .5], ['aat', 'ات', .4], ['t', 'ت', .6], ['et', 'ت', .6], ['lak', 'لك', .5], ['lek', 'لك', .5], ['elak', 'لك', .5], ['ly', 'لي', .5], ['li', 'لي', .5], ['ely', 'لي', .5], ['lo', 'له', .6], ['elo', 'له', .6], ['laha', 'لها', .6], ['lha', 'لها', .6], ['lhom', 'لهم', .6], ['lohom', 'لهم', .6], ['lena', 'لنا', .6]];
  // Fixed spellings that no letter rule reaches.
  var FIX = { 'el7amdulellah': 'الحمد لله', 'elhamdulellah': 'الحمد لله', 'al7amdulellah': 'الحمد لله', '7a2olak': 'هقولك', 'ha2olak': 'هقولك', '7a2olko': 'هقولكم', 'a2olak': 'أقولك', 'a2olko': 'أقولكم', '2ally': 'قاللي', '2ali': 'قالي', '2aly': 'قالي', 'a2ol': 'أقول', 'ha2ol': 'هقول', '7a2ol': 'هقول', '3andoko': 'عندكم', '3andko': 'عندكم', '3andokom': 'عندكم', 'ma3ako': 'معاكم', '3aleko': 'عليكم', 'leko': 'ليكم', so2al: 'سؤال', soaal: 'سؤال', su2al: 'سؤال', basha: 'باشا', bacha: 'باشا', pasha: 'باشا', insha2allah: 'إن شاء الله', 'insha2alah': 'إن شاء الله', '3alaykom': 'عليكم', '3alaykum': 'عليكم', '3alaikom': 'عليكم', '3alaikum': 'عليكم', '3aleykom': 'عليكم', '3aleykum': 'عليكم', '3alikom': 'عليكم', '3alekom': 'عليكم', alaykom: 'عليكم', alaykum: 'عليكم', alaikum: 'عليكم', inshallah: 'إن شاء الله', inshalla: 'إن شاء الله', enshallah: 'إن شاء الله', enshalla: 'إن شاء الله', nshallah: 'إن شاء الله', isa: 'إن شاء الله', mashallah: 'ما شاء الله', masha2allah: 'ما شاء الله', '7amdolellah': 'الحمد لله', el7amdolellah: 'الحمد لله', el7amdolelah: 'الحمد لله', el7amdulilah: 'الحمد لله', el7amdulillah: 'الحمد لله', elhamdolellah: 'الحمد لله', elhamdulillah: 'الحمد لله', alhamdulillah: 'الحمد لله', al7amdulillah: 'الحمد لله', al7amdulilah: 'الحمد لله', hamdulillah: 'الحمد لله', '7amdulilah': 'الحمد لله', '7amdella': 'حمد الله', lelah: 'لله', lellah: 'لله', allah: 'الله', walahi: 'والله', wallahi: 'والله', wallahy: 'والله', wlahy: 'والله', wallah: 'والله', walla: 'والله', yallah: 'يلا', yalla: 'يلا', yala: 'يلا', '3shan': 'عشان', '3lshan': 'علشان', ok: 'أوكي', okay: 'أوكي', okey: 'أوكي', oki: 'أوكي', okk: 'أوكي', da: 'ده', dah: 'ده', dh: 'ده', di: 'دي', dy: 'دي', de: 'دي', dee: 'دي', eh: 'إيه', eih: 'إيه', eeh: 'إيه', eyh: 'إيه', ehh: 'إيه', leh: 'ليه', leih: 'ليه', leeh: 'ليه', lih: 'ليه', lyh: 'ليه', msh: 'مش', mesh: 'مش', mish: 'مش', mosh: 'مش', mush: 'مش', bs: 'بس', bas: 'بس', bass: 'بس', la: 'لا', la2: 'لأ', laa: 'لا', la2a: 'لأ', w: 'و', we: 'و', wa: 'و', wi: 'و', o: 'و', b: 'ب', be: 'ب', fe: 'في', fi: 'في', f: 'في', fy: 'في', men: 'من', mn: 'من', min: 'من', meen: 'مين', le: 'ل', l: 'ل', li: 'لي', lya: 'ليا', leya: 'ليا', ana: 'أنا', ena: 'إني', ya: 'يا', el: 'ال', al: 'ال', il: 'ال', ma: 'ما', ha: 'ها', '3a': 'ع', '3ala': 'على', ala: 'على', '3la': 'على', '3': 'ع', '3an': 'عن', '3n': 'عن', ely: 'اللي', elle: 'اللي', ille: 'اللي', ally: 'اللي', aly: 'اللي', elly: 'اللي', elli: 'اللي', eli: 'اللي', illi: 'اللي', illy: 'اللي', keda: 'كده', kda: 'كده', kdh: 'كده', kedah: 'كده', kida: 'كده', dlw2ty: 'دلوقتي', dlwa2ty: 'دلوقتي', delwa2ty: 'دلوقتي', dilwa2ti: 'دلوقتي', delwa2ti: 'دلوقتي', dilwa2ty: 'دلوقتي', thx: 'ثانكس', thanks: 'ثانكس', merci: 'ميرسي', mersi: 'ميرسي', hi: 'هاي', bye: 'باي', plz: 'بليز', please: 'بليز', sorry: 'سوري', whatsapp: 'واتساب', facebook: 'فيسبوك', instagram: 'إنستجرام', tiktok: 'تيك توك', delivery: 'دليفري', order: 'أوردر', online: 'أونلاين', offline: 'أوفلاين', cash: 'كاش', visa: 'فيزا', size: 'سايز', sizes: 'سايزات', shipping: 'شحن', email: 'إيميل', mobile: 'موبايل', laptop: 'لابتوب', video: 'فيديو', link: 'لينك', lol: 'هههه', xl: 'XL', xxl: 'XXL', sm: 'SM', haha: 'هاها', hahaha: 'هاهاها', hhhh: 'هههه', gdn: 'جدًا', gdan: 'جدًا', gedan: 'جدًا', geddan: 'جدًا', giddan: 'جدًا', jiddan: 'جدًا', jdn: 'جدًا', awy: 'أوي', awi: 'أوي', awii: 'أوي', '2wy': 'أوي', shokran: 'شكرًا', shukran: 'شكرًا', '4okran': 'شكرًا', tab3an: 'طبعًا', '6ab3an': 'طبعًا', ahlan: 'أهلًا', aslan: 'أصلًا', '3amatan': 'عامةً', '3adatan': 'عادةً', '3omoman': 'عمومًا', masalan: 'مثلًا', mathalan: 'مثلًا', fe3lan: 'فعلًا', abadan: 'أبدًا', dayman: 'دايمًا', da2eman: 'دائمًا', da2iman: 'دائمًا', ta2reban: 'تقريبًا', ta2riban: 'تقريبًا', taqriban: 'تقريبًا', '7awaly': 'حوالي', salam: 'سلام', slm: 'سلام', bokra: 'بكرة', bukra: 'بكرة', b2a: 'بقى', ba2a: 'بقى', ba2aa: 'بقى', aho: 'أهو', ahe: 'أهي', ahy: 'أهي', aywa: 'أيوه', aiwa: 'أيوه', aywaa: 'أيوه', ah: 'آه', aah: 'آه', '3nd': 'عند', '3ndy': 'عندي', '3ndk': 'عندك', '3ndi': 'عندي', nti: 'إنتي', nta: 'إنت', enta: 'إنت', inta: 'إنت', enty: 'إنتي', enti: 'إنتي', inti: 'إنتي', inty: 'إنتي', ento: 'إنتوا', entu: 'إنتوا', intu: 'إنتوا', homa: 'هما', homma: 'هما', huma: 'هما', hya: 'هي', heya: 'هي', hiya: 'هي', hwa: 'هو', howa: 'هو', huwa: 'هو', e7na: 'إحنا', '27na': 'إحنا', i7na: 'إحنا', ehna: 'إحنا', '7ad': 'حد', '7aga': 'حاجة', '7ga': 'حاجة', haga: 'حاجة', '7agat': 'حاجات', kol: 'كل', kl: 'كل', kul: 'كل', kull: 'كل', koll: 'كل', '7ata': 'حتى', '7atta': 'حتى', hatta: 'حتى', leel: 'ليل', lama: 'لما', lamma: 'لما', kont: 'كنت', kunt: 'كنت', knt: 'كنت', kant: 'كانت', kanet: 'كانت', kanit: 'كانت', knna: 'كنا', hdi: 'هدي', '7da': 'حدا', hda: 'حدا', bdo: 'بدو', bdna: 'بدنا', bdi: 'بدي', bdk: 'بدك', mbarh: 'مبارح', mbare7: 'مبارح', mbarih: 'مبارح', embare7: 'امبارح', embari7: 'امبارح', imbare7: 'امبارح', sar: 'صار', enaharda: 'النهارده', ennaharda: 'النهارده', elnaharda: 'النهارده', enharda: 'النهارده', enhrda: 'النهارده', elnharda: 'النهارده', naharda: 'النهارده', innaharda: 'النهارده', bkam: 'بكام', bekam: 'بكام', bikam: 'بكام', bakam: 'بكام', kam: 'كام', location: 'لوكيشن', call: 'كول', message: 'ماسدج', product: 'بروداكت', price: 'برايس', available: 'متاح', vodafone: 'فودافون', instapay: 'إنستاباي', google: 'جوجل', youtube: 'يوتيوب', iphone: 'آيفون', samsung: 'سامسونج', meeting: 'ميتينج', team: 'تيم', manager: 'مانجر', page: 'بيدج', story: 'ستوري', post: 'بوست', like: 'لايك', share: 'شير', comment: 'كومنت', live: 'لايف', account: 'أكونت', password: 'باسورد', wifi: 'واي فاي', charger: 'شاحن', number: 'نمبر', code: 'كود', offer: 'أوفر', sale: 'سيل', black: 'بلاك', white: 'وايت', small: 'سمول', medium: 'ميديم', large: 'لارج', gym: 'جيم', weekend: 'ويك إند', burger: 'برجر', pizza: 'بيتزا', mall: 'مول', chat: 'شات', course: 'كورس', exam: 'امتحان', file: 'فايل', photo: 'فوتو', dress: 'دريس', shop: 'شوب', store: 'ستور', website: 'ويب سايت', site: 'سايت', w8: 'استنى' };
  var own = function (t, k) { return Object.prototype.hasOwnProperty.call(t, k) && t[k]; };   // "constructor" is a word too
  var JOIN = { el: 1, al: 1, il: 1, l: 1, bel: 1, bil: 1, lel: 1, lil: 1, fel: 1, fil: 1, wel: 1, wil: 1, '3al': 1, b: 1, be: 1, le: 1, w: 1, we: 1, wa: 1, wi: 1, mel: 1, mil: 1, f: 0 };
  var SUN = /^([eia])(sh|th|dh|[sdtrzn6945])\2/;

  var words = null, weights = null;
  function load(text) {                       // sorted lines, "word" + one weight letter
    var L = text.split('\n'), i, w;
    words = new Array(L.length); weights = new Array(L.length); tri = null;
    for (i = 0; i < L.length; i++) { w = L[i]; words[i] = w.slice(0, -1); weights[i] = (w.charCodeAt(w.length - 1) - 97) * .22 + 1.2; }
  }
  function lower(s, lo, hi) { while (lo < hi) { var m = (lo + hi) >> 1; if (words[m] < s) { lo = m + 1; } else { hi = m; } } return lo; }
  function range(p, lo, hi) {                 // the dictionary rows that start with p
    var a = lower(p, lo, hi), b = lower(p.slice(0, -1) + String.fromCharCode(p.charCodeAt(p.length - 1) + 1), a, hi);
    return a < b ? [a, b] : null;
  }
  function weight(w) { var i = lower(w, 0, words.length); return words[i] === w ? weights[i] : 0; }

  function clean(s) {
    return s.toLowerCase().replace(/[ḥ]/g, '7').replace(/[ḍ]/g, "9'").replace(/[ṣ]/g, '9').replace(/[ṭ]/g, '6').replace(/[ẓ]/g, "6'").replace(/[éèê]/g, 'e').replace(/[áàâā]/g, 'a').replace(/[íîī]/g, 'i').replace(/[óôō]/g, 'o').replace(/[úûū]/g, 'u').replace(/ç/g, 's').replace(/[’‘`´]/g, "'");
  }
  // "nazel", "fasel": an a before one consonant and e or i is usually written as a letter
  var LONG = /^a(?:sh|kh|gh|th|dh|[bcdfghjklmnpqrstvwxyz2-9])[ei](?:[bcdfghjklmnpqrstvwxyz2-9]|$)/;
  var PART = [['ا', .2], ['', .5], ['أ', .8]];
  function steps(s, i, cons) {                // every way to read the next one to three letters
    var out = [], n, p, t;
    for (n = 3; n > 0; n--) {
      p = s.substr(i, n); if (p.length < n) { continue; }
      t = null;
      if (i + n === s.length && END[p] && !(cons && p === 't')) { t = END[p]; if (i === 0 && START[p]) { t = t.concat(START[p]); } }
      else if (i === 0 && START[p]) { t = START[p]; }
      else if (p === 'a' && LONG.test(s.slice(i))) { t = PART; }
      else { t = C[p]; }
      if (i + n === s.length && i > 1 && (p === 'et' || p === 'it' || p === 'at')) { out.push([2, [['ة', cons ? .05 : .75]]]); }
      if (t) { out.push([n, t]); }
    }
    p = s.charAt(i);
    if (p === s.charAt(i + 1) && C[p] && !/[aeiou]/.test(p)) { out.push([2, C[p].map(function (x) { return [x[0], x[1] - .02]; })]); }
    return out;
  }
  var K = 90;
  // All dictionary words that the Latin string can spell, best first.
  function lookup(s, from, cons) {
    var n = s.length, at = [], i, found = [];
    for (i = 0; i <= n; i++) { at.push(null); }
    at[from] = { '': [0, 0, words.length] };
    for (i = from; i < n; i++) {
      var cur = at[i]; if (!cur) { continue; }
      var keys = Object.keys(cur);
      if (keys.length > K) { keys.sort(function (a, b) { return cur[a][0] - cur[b][0]; }); keys.length = K; }
      var st = steps(from ? s.slice(from) : s, i - from, cons);
      for (var k = 0; k < keys.length; k++) {
        var pre = keys[k], v = cur[pre];
        for (var j = 0; j < st.length; j++) {
          for (var t = 0; t < st[j][1].length; t++) {
            var ar = st[j][1][t][0], c = v[0] + st[j][1][t][1], next = pre + ar, r = ar ? range(next, v[1], v[2]) : [v[1], v[2]];
            if (!r || (!next && i + st[j][0] === n)) { continue; }
            var box = at[i + st[j][0]] || (at[i + st[j][0]] = {});
            if (!box[next] || box[next][0] > c) { box[next] = [c, r[0], r[1]]; }
          }
        }
      }
    }
    for (i = from + 1; i <= n; i++) {
      if (!at[i]) { continue; }
      var rest = s.slice(i), sfx = i === n ? [['', '', 0]] : SUF.filter(function (x) { return x[0] === rest; });
      if (!sfx.length) { continue; }
      for (var w in at[i]) {
        if (!w) { continue; }
        var f = weight(w), bound = w;
        if (!f && i < n && w.charAt(w.length - 1) === 'ت') { f = weight(w.slice(0, -1) + 'ة') - .3; }     // maktabty = مكتبة + ي
        if (!(f > 0) || (i < n && (w.length < 2 || w.charAt(w.length - 1) === 'ة'))) { continue; }
        for (var q = 0; q < sfx.length; q++) { found.push([bound + sfx[q][1], at[i][w][0] + sfx[q][2] + (i < n ? .35 : 0), f]); }
      }
    }
    return found;
  }
  // How usual one letter is after the two before it, learnt from the word list when it loads.
  var tri = null;
  function learn() {
    var c3 = {}, c2 = {}, i, j, w, k;
    for (i = 0; i < words.length; i += 1) {
      w = '^^' + words[i] + '$';
      for (j = 2; j < w.length; j++) { k = w.substr(j - 2, 2); c2[k] = (c2[k] || 0) + 1; k += w.charAt(j); c3[k] = (c3[k] || 0) + 1; }
    }
    tri = function (two, one) { return Math.log(((c3[two + one] || 0) + .4) / ((c2[two] || 0) + 16)); };
  }
  function plain(s) {                         // letters only, for names and words the list does not have
    if (!tri) { learn(); }
    var at = [], i, n = s.length; for (i = 0; i <= n; i++) { at.push(null); } at[0] = { '': 0 };
    for (i = 0; i < n; i++) {
      if (!at[i]) { continue; }
      var keys = Object.keys(at[i]).sort(function (a, b) { return at[i][a] - at[i][b]; }).slice(0, 14), st = steps(s, i);
      keys.forEach(function (pre) {
        st.forEach(function (x) {
          x[1].forEach(function (y) {
            var out = pre, c = at[i][pre] + y[1] * 2.3, q;
            for (q = 0; q < y[0].length; q++) { c -= tri(('^^' + out).slice(-2), y[0].charAt(q)) * .5; out += y[0].charAt(q); }
            if (i + x[0] === n) { c -= tri(('^^' + out).slice(-2), '$') * .5; if (!out) { return; } }
            var o = at[i + x[0]] || (at[i + x[0]] = {});
            if (o[out] === undefined || o[out] > c) { o[out] = c; }
          });
        });
      });
    }
    if (!at[n]) { return s; }
    return Object.keys(at[n]).sort(function (a, b) { return at[n][a] - at[n][b]; })[0] || s;
  }
  function squeeze(s) { return s.replace(/([a-z2-9])\1{2,}/g, function (m, c) { return /[aeiou]/.test(c) ? c + c : c; }); }

  /** Best Arabic spellings of one Latin word: [{ text, score, known }] */
  function word(raw, max, cons) {
    var s = squeeze(clean(raw)).replace(/^'+|'+$/g, ''), best = {}, list;
    if (!s) { return [{ text: raw, score: 0, known: true }]; }
    function put(ar, sc) { if (best[ar] === undefined || best[ar] < sc) { best[ar] = sc; } }
    if (own(FIX, s)) { put(FIX[s], 99); }
    var forms = [[s, 0]], m = SUN.exec(s);
    if (m && s.length > 5) { forms.push(['el' + s.slice(1 + m[2].length), .1]); }
    forms.forEach(function (fm) {
      PRE.forEach(function (p) {
        if (p[0] && (fm[0].indexOf(p[0]) !== 0 || fm[0].length < p[0].length + 2)) { return; }
        if (fm[1] && p[1] !== 'ال') { return; }
        lookup(fm[0], p[0].length, cons).forEach(function (f) {
          if (p[1] && f[0].length < 2) { return; }
          if (/^ال/.test(f[0]) && /ال$/.test(p[1])) { return; }
          var ar = p[1] + f[0], sc = f[2] * .62 - (f[1] + p[2] + fm[1]) * 1.75;
          if (p[1] && p[1] !== 'ال') { sc -= .35; }
          put(ar.replace(/^للا([^ل])/, 'للا$1'), sc);
        });
      });
    });
    list = Object.keys(best).map(function (k) { return { text: k, score: best[k], known: true }; }).sort(function (a, b) { return b.score - a.score; });
    var p = plain(s);
    if (!list.length || list[0].score < -1.6) { list.unshift({ text: p, score: 0, known: false }); }
    else if (!best[p]) { list.splice(Math.min(list.length, (max || 5) - 1), 0, { text: p, score: -9, known: false }); }
    return list.slice(0, max || 5);
  }

  /** A whole text: a list of { source, options } pieces; options is null for spaces, marks, numbers and Arabic. */
  function parse(text) {
    var tk = String(text).match(/(?:https?:\/\/|www\.)\S+|[\w.+-]+@[\w-]+\.[\w.]+|[@#][\w.]+|[A-Za-z0-9$ḥḍṣṭẓéèêáàâāíîīóôōúûūç’‘`´'\-]+|[@#]|[^@#A-Za-z0-9$ḥḍṣṭẓéèêáàâāíîīóôōúûūç’‘`´'\-]+/g) || [], out = [], i;
    for (i = 0; i < tk.length; i++) {
      var t = tk[i], low = clean(t);
      if (/^(https?:\/\/|www\.|[@#])|\w@\w/.test(t)) { out.push({ source: t, options: null, text: t }); continue; }
      if (!/[a-z$]/.test(low)) {
        var alone = { '3': 1 }[low] && tk[i + 1] === ' ' ? 0 : 0;
        out.push({ source: t, options: null, text: alone ? 'ع' : t.replace(/\?/g, '؟').replace(/,/g, '،').replace(/;/g, '؛') }); continue;
      }
      var parts = low.split('-').filter(Boolean);
      if (parts.length > 1 && !own(JOIN, parts[0])) { out.push({ source: t, options: word(low.replace(/-/g, ''), 5) }); continue; }
      // "el makan", "w ana", "fel beit": the small word belongs to the next one
      if (own(JOIN, low) && tk[i + 1] === ' ' && tk[i + 2] && /[a-z]/.test(clean(tk[i + 2])) ) {
        var nx = clean(tk[i + 2]), pre = { w: 'و', we: 'و', wa: 'و', wi: 'و', b: 'ب', be: 'ب', le: 'ل' }[low], step = 2;
        if (pre && own(JOIN, nx) && tk[i + 3] === ' ' && tk[i + 4]) { nx = clean(tk[i + 4]); step = 4; pre += { el: 'ال', al: 'ال', il: 'ال', l: 'ال', bel: 'بال', fel: 'في ال', lel: 'لل', '3al': 'عال' }[clean(tk[i + 2])] || ''; }
        else if (!pre) { pre = { el: 'ال', al: 'ال', il: 'ال', l: 'ال', bel: 'بال', bil: 'بال', lel: 'لل', lil: 'لل', fel: 'في ال', fil: 'في ال', wel: 'وال', wil: 'وال', '3al': 'عال', mel: 'من ال', mil: 'من ال' }[low]; }
        if (pre === 'بال' && step === 4) { pre = 'بال'; }
        pre = pre.replace(/^لال/, 'لل');
        if (nx.length > 1) {
          out.push({ source: tk.slice(i, i + step + 1).join(''), options: word(nx, 6).filter(function (o) { return !(/ال$|لل$/.test(pre) && /^ال/.test(o.text) && o.text !== 'اللي'); }).map(function (o) { return { text: pre + o.text, score: o.score, known: o.known }; }) });
          if (low === 'l' && step === 2) { var two = out[out.length - 1].options; two.splice(1, 0, { text: ('ل' + word(nx, 1)[0].text).replace(/^لال/, 'لل'), score: 0, known: true }); }
          if (!out[out.length - 1].options.length) { out[out.length - 1].options = [{ text: pre + plain(nx), score: 0, known: false }]; }
          i += step; continue;
        }
      }
      out.push({ source: t, options: word(low.replace(/-/g, ''), 5, /[a-z0-9](et|it|at)$/.test(low) && tk[i + 1] === ' ' && /^(el|al|il)/.test(clean(tk[i + 2] || ''))) });
    }
    out.forEach(function (o) { if (o.options) { o.text = o.options[0].text; } });
    return out;
  }
  function convert(text) { return parse(text).map(function (p) { return p.text; }).join(''); }
  return { load: load, word: word, parse: parse, convert: convert, ready: function () { return !!words; } };
});
