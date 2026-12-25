/**
 * The fonts every PostScript printer has, for text in a font the file does not bring: which letter
 * each code stands for and how wide it is. The names and widths are the ones Adobe publishes for its 14 base fonts.
 */
import { codesOf, letterBelow, STANDARD } from './glyphnames.js';

/** Letter names by code, written as in `glyphnames.ts`. */
const CODES = {
  ISOLatin1: `32 space exclam quotedbl numbersign dollar percent ampersand quoteright parenleft parenright asterisk plus comma minus period slash zero one two three
four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash
bracketright asciicircum underscore quoteleft a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde 144 dotlessi
grave acute circumflex tilde macron breve dotaccent dieresis 154 ring cedilla 157 hungarumlaut ogonek caron space exclamdown cent sterling currency yen
brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot hyphen registered macron degree plusminus twosuperior threesuperior acute mu
paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown Agrave Aacute Acircumflex Atilde
Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis Eth Ntilde Ograve Oacute Ocircumflex Otilde
Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls agrave aacute acircumflex atilde adieresis aring ae ccedilla
egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave
uacute ucircumflex udieresis yacute thorn ydieresis`,
  Symbol: `32 space exclam universal numbersign existential percent ampersand suchthat parenleft parenright asteriskmath plus comma minus period slash zero one
two three four five six seven eight nine colon semicolon less equal greater question congruent Alpha Beta Chi Delta Epsilon Phi Gamma Eta Iota theta1
Kappa Lambda Mu Nu Omicron Pi Theta Rho Sigma Tau Upsilon sigma1 Omega Xi Psi Zeta bracketleft therefore bracketright perpendicular underscore
radicalex alpha beta chi delta epsilon phi gamma eta iota phi1 kappa lambda mu nu omicron pi theta rho sigma tau upsilon omega1 omega xi psi zeta
braceleft bar braceright similar 160 Euro Upsilon1 minute lessequal fraction infinity florin club diamond heart spade arrowboth arrowleft arrowup
arrowright arrowdown degree plusminus second greaterequal multiply proportional partialdiff bullet divide notequal equivalence approxequal ellipsis
arrowvertex arrowhorizex carriagereturn aleph Ifraktur Rfraktur weierstrass circlemultiply circleplus emptyset intersection union propersuperset
reflexsuperset notsubset propersubset reflexsubset element notelement angle gradient registerserif copyrightserif trademarkserif product radical
dotmath logicalnot logicaland logicalor arrowdblboth arrowdblleft arrowdblup arrowdblright arrowdbldown lozenge angleleft registersans copyrightsans
trademarksans summation parenlefttp parenleftex parenleftbt bracketlefttp bracketleftex bracketleftbt bracelefttp braceleftmid braceleftbt braceex 241
angleright integral integraltp integralex integralbt parenrighttp parenrightex parenrightbt bracketrighttp bracketrightex bracketrightbt bracerighttp
bracerightmid bracerightbt`,
  ZapfDingbats: `32 space a1 a2 a202 a3 a4 a5 a119 a118 a117 a11 a12 a13 a14 a15 a16 a105 a17 a18 a19 a20 a21 a22 a23 a24 a25 a26 a27 a28 a6 a7 a8 a9 a10 a29 a30 a31
a32 a33 a34 a35 a36 a37 a38 a39 a40 a41 a42 a43 a44 a45 a46 a47 a48 a49 a50 a51 a52 a53 a54 a55 a56 a57 a58 a59 a60 a61 a62 a63 a64 a65 a66 a67 a68 a69
a70 a71 a72 a73 a74 a203 a75 a204 a76 a77 a78 a79 a81 a82 a83 a84 a97 a98 a99 a100 128 a89 a90 a93 a94 a91 a92 a205 a85 a206 a86 a87 a88 a95 a96 161
a101 a102 a103 a104 a106 a107 a108 a112 a111 a110 a109 a120 a121 a122 a123 a124 a125 a126 a127 a128 a129 a130 a131 a132 a133 a134 a135 a136 a137 a138
a139 a140 a141 a142 a143 a144 a145 a146 a147 a148 a149 a150 a151 a152 a153 a154 a155 a156 a157 a158 a159 a160 a161 a163 a164 a196 a165 a192 a166 a167
a168 a169 a170 a171 a172 a173 a162 a174 a175 a176 a177 a178 a179 a193 a180 a199 a181 a200 a182 241 a201 a183 a184 a197 a185 a194 a198 a186 a195 a187
a188 a189 a190 a191`,
};
/** The letter each code stands for in the encodings a program can ask for by name, and in the two fonts that have their own. */
export const ENCODINGS: Readonly<Record<'Standard' | keyof typeof CODES, readonly string[]>> = {
  Standard: STANDARD,
  ISOLatin1: codesOf(CODES.ISOLatin1),
  Symbol: codesOf(CODES.Symbol),
  ZapfDingbats: codesOf(CODES.ZapfDingbats),
};

/**
 * The letters of the text fonts, after their width in Helvetica, Helvetica-Bold, Times-Roman, Times-Bold,
 * Times-Italic and Times-BoldItalic, in thousandths of the font size, or after one width for all six.
 * An accented letter is as wide as the letter below unless it is listed.
 */
const TEXT = `667 722 722 722 611 667 A, 1000 1000 889 1000 889 944 AE, 667 722 667 667 611 667 B, 722 722 667 722 667 667 C, 722 D Dcroat Eth U, 612 Delta, 667 667 611 667
611 667 E, 556 556 500 500 500 500 Euro cent currency dagger daggerdbl dollar eight endash five florin four guillemotleft guillemotright nine numbersign one
section seven six sterling three two underscore yen zero, 611 611 556 611 611 667 F, 778 778 722 778 722 722 G O Oslash Q, 722 722 722 778 722 778 H, 278 278
333 389 333 389 I, 500 556 389 500 444 500 J, 667 722 722 778 667 667 K, 556 611 611 667 556 611 L Lslash, 556 611 611 667 611 611 Lcaron, 833 833 889 944 833
889 M, 722 722 722 722 667 722 N, 1000 1000 889 1000 944 944 OE, 667 667 556 611 611 611 P Thorn, 722 722 667 722 611 667 R, 667 667 556 556 500 556 S, 611
611 611 667 556 611 T Z, 667 667 722 722 611 667 V X, 944 944 944 1000 833 889 W, 667 667 722 722 556 611 Y, 556 556 444 500 500 500 a, 333 acute breve caron
cedilla circumflex dieresis dotaccent grave guilsinglleft guilsinglright hungarumlaut hyphen macron ogonek parenleft parenright ring tilde, 889 889 667 722
667 722 ae, 667 722 778 833 778 778 ampersand, 469 584 469 581 422 570 asciicircum, 584 584 541 520 541 570 asciitilde, 389 389 500 500 500 500 asterisk, 1015
975 921 930 920 832 at, 556 611 500 556 500 500 b d dcroat p q thorn, 278 backslash dotlessi iacute icircumflex idieresis igrave imacron slash, 260 280 200
220 275 220 bar brokenbar, 334 389 480 394 400 348 braceleft braceright, 278 333 333 333 389 333 bracketleft bracketright, 350 bullet, 500 556 444 444 444 444
c, 278 333 278 333 333 333 colon semicolon, 278 278 250 250 250 250 comma period periodcentered space, 250 commaaccent, 737 737 760 747 760 747 copyright
registered, 643 743 588 672 544 608 dcaron, 400 degree, 584 584 564 570 675 570 divide equal greater less multiply plus plusminus, 556 556 444 444 444 444 e,
1000 1000 1000 1000 889 1000 ellipsis emdash, 556 611 500 500 500 500 eth g o, 278 333 333 333 333 389 exclam, 333 333 333 333 389 389 exclamdown, 278 333 333
333 278 333 f, 500 611 556 556 500 556 fi fl, 167 fraction, 611 611 500 556 500 500 germandbls, 549 greaterequal lessequal notequal, 556 611 500 556 500 556 h
n u, 222 278 278 278 278 278 i l lslash, 222 278 278 333 278 278 j, 500 556 500 556 444 500 k, 299 400 344 394 300 382 lcaron, 584 584 564 570 675 606
logicalnot minus, 471 494 471 494 471 494 lozenge, 833 889 778 833 722 778 m, 556 611 500 556 500 576 mu, 944 944 722 722 667 722 oe, 834 834 750 750 750 750
onehalf onequarter threequarters, 333 333 300 300 300 300 onesuperior threesuperior twosuperior, 370 370 276 300 276 266 ordfeminine, 365 365 310 330 310 300
ordmasculine, 611 611 500 500 500 500 oslash, 537 556 453 540 523 500 paragraph, 476 494 476 494 476 494 partialdiff, 889 889 833 1000 833 833 percent, 1000
perthousand, 556 611 444 500 500 500 question, 611 611 444 500 500 500 questiondown, 355 474 408 555 420 555 quotedbl, 333 500 444 500 556 500 quotedblbase
quotedblleft quotedblright, 222 278 333 333 333 333 quoteleft quoteright quotesinglbase, 191 238 180 278 214 278 quotesingle, 333 389 333 444 389 389 r, 453
549 453 549 453 549 radical, 500 556 389 389 389 389 s, 600 summation, 278 333 278 333 278 278 t, 317 389 326 416 300 366 tcaron, 1000 1000 980 1000 980 1000
trademark, 500 556 500 500 444 444 v y, 722 778 722 722 667 667 w, 500 556 500 500 444 500 x, 500 500 444 444 389 389 z`;
/** The letters of Symbol and of ZapfDingbats, after their width. */
const SYMBOL = `250 space comma period dotmath, 333 exclam parenleft parenright Iota bracketleft bracketright, 713 universal omega1 infinity proportional propersuperset
reflexsuperset notsubset propersubset reflexsubset element notelement gradient logicalnot summation, 500 numbersign asteriskmath zero one two three four five
six seven eight nine underscore radicalex florin, 549 existential plus minus less equal greater congruent beta chi kappa lambda omicron pi rho similar
lessequal plusminus greaterequal multiply divide notequal equivalence approxequal radical, 833 percent, 778 ampersand, 439 suchthat sigma1 epsilon tau, 278
slash colon semicolon, 444 question, 722 Alpha Chi Eta Kappa Nu Omicron, 667 Beta, 612 Delta, 611 Epsilon Tau Zeta, 763 Phi, 603 Gamma eta phi1 sigma arrowup
arrowdown arrowvertex logicaland logicalor arrowdblup arrowdbldown, 631 theta1 alpha, 686 Lambda omega psi Ifraktur integraltp integralex integralbt, 889 Mu,
768 Pi Omega circlemultiply circleplus intersection union angle, 741 Theta, 556 Rho, 592 Sigma, 690 Upsilon, 645 Xi, 795 Psi Rfraktur, 863 therefore, 658
perpendicular carriagereturn, 494 delta zeta partialdiff lozenge bracelefttp braceleftmid braceleftbt braceex bracerighttp bracerightmid bracerightbt, 521 phi
nu theta, 411 gamma second, 329 iota angleleft angleright, 576 mu upsilon, 493 xi, 480 braceleft braceright, 200 bar, 750 Euro, 620 Upsilon1, 247 minute, 167
fraction, 753 club diamond heart spade, 1042 arrowboth arrowdblboth, 987 arrowleft arrowright weierstrass arrowdblleft arrowdblright, 400 degree, 460 bullet,
1000 ellipsis arrowhorizex, 823 aleph emptyset product, 790 registerserif copyrightserif registersans copyrightsans apple, 890 trademarkserif, 786
trademarksans, 384 parenlefttp parenleftex parenleftbt bracketlefttp bracketleftex bracketleftbt parenrighttp parenrightex parenrightbt bracketrighttp
bracketrightex bracketrightbt, 274 integral`;
const DINGBATS = `278 space, 974 a1 a202 a18, 961 a2, 980 a3, 719 a4, 789 a5 a37 a60 a61, 790 a119 a32 a47, 791 a118 a69 a71, 690 a117, 960 a11, 939 a12, 549 a13, 855 a14, 911
a15 a105, 933 a16, 945 a17, 755 a19, 846 a20, 762 a21 a74 a203, 761 a22 a73, 571 a23, 677 a24, 763 a25, 760 a26 a107 a108 a183, 759 a27 a53 a75 a204, 754 a28,
494 a6, 552 a7, 537 a8, 577 a9, 692 a10, 786 a29 a66, 788 a30 a31 a78 a120 a121 a122 a123 a124 a125 a126 a127 a128 a129 a130 a131 a132 a133 a134 a135 a136
a137 a138 a139 a140 a141 a142 a143 a144 a145 a146 a147 a148 a149 a150 a151 a152 a153 a154 a155 a156 a157 a158 a159, 793 a33, 794 a34, 816 a35 a41, 823 a36
a39, 841 a38, 833 a40, 831 a42 a187, 923 a43, 744 a44, 723 a45, 749 a46, 792 a48 a52, 695 a49, 776 a50 a112, 768 a51, 707 a54 a62, 708 a55, 682 a56, 701 a57,
826 a58, 815 a59, 687 a63, 696 a64 a181 a200, 689 a65, 787 a67, 713 a68, 785 a70, 873 a72 a171 a188, 892 a76 a77, 784 a79, 438 a81, 138 a82, 277 a83, 415 a84,
392 a97 a98, 668 a99 a100, 390 a89 a90, 317 a93 a94, 276 a91 a92, 509 a205 a85, 410 a206 a86, 234 a87 a88, 334 a95 a96, 732 a101, 544 a102 a103, 910 a104, 667
a106, 595 a111, 694 a110, 626 a109, 894 a160, 838 a161, 1016 a163, 458 a164, 748 a196 a192, 924 a165 a173 a162, 918 a166 a191, 927 a167 a189, 928 a168 a169,
834 a170, 828 a172, 917 a174, 930 a175, 931 a176, 463 a177, 883 a178, 836 a179 a193, 867 a180 a199, 874 a182 a201, 946 a184, 771 a197 a194, 865 a185, 888 a198
a195, 967 a186, 970 a190`;

function widthsIn(rows: string): Map<string, readonly number[]> {
  const table = new Map<string, readonly number[]>();
  for (const row of rows.split(',')) {
    const words = row.trim().split(/\s/);
    const widths = words.map(Number).filter((width) => width > 0);
    for (const name of words.slice(widths.length)) table.set(name, widths);
  }
  return table;
}
const text = widthsIn(TEXT);
const symbol = widthsIn(SYMBOL);
const dingbats = widthsIn(DINGBATS);
function textWidth(letter: string, column: number): number | undefined {
  const widths = text.get(letter) ?? text.get(letterBelow(letter) ?? '');
  return widths && (widths[column] ?? widths[0]);
}

export type Widths = (letter: string) => number | undefined;

const BASE =
  /^(Helvetica|Arial|Times|TimesNewRoman|Courier|CourierNew|Symbol|ZapfDingbats)(?:PS)?(?:MT)?(?:-(Roman|Regular|Bold|Italic|Oblique|BoldItalic|BoldOblique))?(?:MT)?$/;

/**
 * How wide each letter of a base font is, in thousandths of the font size, by the letter's name.
 * Undefined for any other font: its widths are only in the font itself.
 */
export function widthsOf(font: string): Widths | undefined {
  const [, family, style = ''] = BASE.exec(font) ?? [];
  if (!family) return undefined;
  if (family.startsWith('Courier')) return () => 600;
  if (family === 'Symbol') return (letter) => symbol.get(letter)?.[0];
  if (family === 'ZapfDingbats') return (letter) => dingbats.get(letter)?.[0];
  const bold = style.startsWith('Bold') ? 1 : 0;
  const column = family.startsWith('Times') ? 2 + bold + (/Italic|Oblique/.test(style) ? 2 : 0) : bold;
  return (letter) => textWidth(letter, column);
}

/** A width to go by when a font's own widths are not known: those of Helvetica, or of a typewriter. */
export function roughWidthsOf(font: string): Widths {
  return /courier|mono|consol|typewriter/i.test(font) ? () => 600 : (letter) => textWidth(letter, 0);
}
