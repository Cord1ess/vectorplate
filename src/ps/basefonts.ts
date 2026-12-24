/**
 * The fonts every PostScript printer has, for text in a font the file does not bring: which
 * letter each code stands for, which character that letter is, and how wide it is.
 * The names, characters and widths are the ones Adobe publishes for its 14 base fonts.
 */

/** Letter names by code. A number sets the code of the name after it; the names that follow count on from there. */
const CODES = {
  Standard: `32 space exclam quotedbl numbersign dollar percent ampersand quoteright parenleft parenright asterisk plus comma hyphen period slash zero one two three
four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash
bracketright asciicircum underscore quoteleft a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde 161 exclamdown
cent sterling fraction yen florin section currency quotesingle quotedblleft guillemotleft guilsinglleft guilsinglright fi fl 177 endash dagger
daggerdbl periodcentered 182 paragraph bullet quotesinglbase quotedblbase quotedblright guillemotright ellipsis perthousand 191 questiondown 193 grave
acute circumflex tilde macron breve dotaccent dieresis 202 ring cedilla 205 hungarumlaut ogonek caron emdash 225 AE 227 ordfeminine 232 Lslash Oslash
OE ordmasculine 241 ae 245 dotlessi 248 lslash oslash oe germandbls`,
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

/**
 * The letters of the text fonts: name, character, then the width in Helvetica, Helvetica-Bold, Times-Roman,
 * Times-Bold, Times-Italic and Times-BoldItalic, in thousandths of the font size.
 */
const TEXT = `A 41 667 722 722 722 611 667, AE c6 1000 1000 889 1000 889 944, Aacute c1 667 722 722 722 611 667, Abreve 102 667 722 722 722 611 667
Acircumflex c2 667 722 722 722 611 667, Adieresis c4 667 722 722 722 611 667, Agrave c0 667 722 722 722 611 667, Amacron 100 667 722 722 722 611 667
Aogonek 104 667 722 722 722 611 667, Aring c5 667 722 722 722 611 667, Atilde c3 667 722 722 722 611 667, B 42 667 722 667 667 611 667
C 43 722 722 667 722 667 667, Cacute 106 722 722 667 722 667 667, Ccaron 10c 722 722 667 722 667 667, Ccedilla c7 722 722 667 722 667 667
D 44 722 722 722 722 722 722, Dcaron 10e 722 722 722 722 722 722, Dcroat 110 722 722 722 722 722 722, Delta 2206 612 612 612 612 612 612
E 45 667 667 611 667 611 667, Eacute c9 667 667 611 667 611 667, Ecaron 11a 667 667 611 667 611 667, Ecircumflex ca 667 667 611 667 611 667
Edieresis cb 667 667 611 667 611 667, Edotaccent 116 667 667 611 667 611 667, Egrave c8 667 667 611 667 611 667, Emacron 112 667 667 611 667 611 667
Eogonek 118 667 667 611 667 611 667, Eth d0 722 722 722 722 722 722, Euro 20ac 556 556 500 500 500 500, F 46 611 611 556 611 611 667
G 47 778 778 722 778 722 722, Gbreve 11e 778 778 722 778 722 722, Gcommaaccent 122 778 778 722 778 722 722, H 48 722 722 722 778 722 778
I 49 278 278 333 389 333 389, Iacute cd 278 278 333 389 333 389, Icircumflex ce 278 278 333 389 333 389, Idieresis cf 278 278 333 389 333 389
Idotaccent 130 278 278 333 389 333 389, Igrave cc 278 278 333 389 333 389, Imacron 12a 278 278 333 389 333 389, Iogonek 12e 278 278 333 389 333 389
J 4a 500 556 389 500 444 500, K 4b 667 722 722 778 667 667, Kcommaaccent 136 667 722 722 778 667 667, L 4c 556 611 611 667 556 611
Lacute 139 556 611 611 667 556 611, Lcaron 13d 556 611 611 667 611 611, Lcommaaccent 13b 556 611 611 667 556 611, Lslash 141 556 611 611 667 556 611
M 4d 833 833 889 944 833 889, N 4e 722 722 722 722 667 722, Nacute 143 722 722 722 722 667 722, Ncaron 147 722 722 722 722 667 722
Ncommaaccent 145 722 722 722 722 667 722, Ntilde d1 722 722 722 722 667 722, O 4f 778 778 722 778 722 722, OE 152 1000 1000 889 1000 944 944
Oacute d3 778 778 722 778 722 722, Ocircumflex d4 778 778 722 778 722 722, Odieresis d6 778 778 722 778 722 722, Ograve d2 778 778 722 778 722 722
Ohungarumlaut 150 778 778 722 778 722 722, Omacron 14c 778 778 722 778 722 722, Oslash d8 778 778 722 778 722 722, Otilde d5 778 778 722 778 722 722
P 50 667 667 556 611 611 611, Q 51 778 778 722 778 722 722, R 52 722 722 667 722 611 667, Racute 154 722 722 667 722 611 667
Rcaron 158 722 722 667 722 611 667, Rcommaaccent 156 722 722 667 722 611 667, S 53 667 667 556 556 500 556, Sacute 15a 667 667 556 556 500 556
Scaron 160 667 667 556 556 500 556, Scedilla 15e 667 667 556 556 500 556, Scommaaccent 218 667 667 556 556 500 556, T 54 611 611 611 667 556 611
Tcaron 164 611 611 611 667 556 611, Tcommaaccent 162 611 611 611 667 556 611, Thorn de 667 667 556 611 611 611, U 55 722 722 722 722 722 722
Uacute da 722 722 722 722 722 722, Ucircumflex db 722 722 722 722 722 722, Udieresis dc 722 722 722 722 722 722, Ugrave d9 722 722 722 722 722 722
Uhungarumlaut 170 722 722 722 722 722 722, Umacron 16a 722 722 722 722 722 722, Uogonek 172 722 722 722 722 722 722, Uring 16e 722 722 722 722 722 722
V 56 667 667 722 722 611 667, W 57 944 944 944 1000 833 889, X 58 667 667 722 722 611 667, Y 59 667 667 722 722 556 611
Yacute dd 667 667 722 722 556 611, Ydieresis 178 667 667 722 722 556 611, Z 5a 611 611 611 667 556 611, Zacute 179 611 611 611 667 556 611
Zcaron 17d 611 611 611 667 556 611, Zdotaccent 17b 611 611 611 667 556 611, a 61 556 556 444 500 500 500, aacute e1 556 556 444 500 500 500
abreve 103 556 556 444 500 500 500, acircumflex e2 556 556 444 500 500 500, acute b4 333 333 333 333 333 333, adieresis e4 556 556 444 500 500 500
ae e6 889 889 667 722 667 722, agrave e0 556 556 444 500 500 500, amacron 101 556 556 444 500 500 500, ampersand 26 667 722 778 833 778 778
aogonek 105 556 556 444 500 500 500, aring e5 556 556 444 500 500 500, asciicircum 5e 469 584 469 581 422 570, asciitilde 7e 584 584 541 520 541 570
asterisk 2a 389 389 500 500 500 500, at 40 1015 975 921 930 920 832, atilde e3 556 556 444 500 500 500, b 62 556 611 500 556 500 500
backslash 5c 278 278 278 278 278 278, bar 7c 260 280 200 220 275 220, braceleft 7b 334 389 480 394 400 348, braceright 7d 334 389 480 394 400 348
bracketleft 5b 278 333 333 333 389 333, bracketright 5d 278 333 333 333 389 333, breve 2d8 333 333 333 333 333 333, brokenbar a6 260 280 200 220 275 220
bullet 2022 350 350 350 350 350 350, c 63 500 556 444 444 444 444, cacute 107 500 556 444 444 444 444, caron 2c7 333 333 333 333 333 333
ccaron 10d 500 556 444 444 444 444, ccedilla e7 500 556 444 444 444 444, cedilla b8 333 333 333 333 333 333, cent a2 556 556 500 500 500 500
circumflex 2c6 333 333 333 333 333 333, colon 3a 278 333 278 333 333 333, comma 2c 278 278 250 250 250 250, commaaccent f6c3 250 250 250 250 250 250
copyright a9 737 737 760 747 760 747, currency a4 556 556 500 500 500 500, d 64 556 611 500 556 500 500, dagger 2020 556 556 500 500 500 500
daggerdbl 2021 556 556 500 500 500 500, dcaron 10f 643 743 588 672 544 608, dcroat 111 556 611 500 556 500 500, degree b0 400 400 400 400 400 400
dieresis a8 333 333 333 333 333 333, divide f7 584 584 564 570 675 570, dollar 24 556 556 500 500 500 500, dotaccent 2d9 333 333 333 333 333 333
dotlessi 131 278 278 278 278 278 278, e 65 556 556 444 444 444 444, eacute e9 556 556 444 444 444 444, ecaron 11b 556 556 444 444 444 444
ecircumflex ea 556 556 444 444 444 444, edieresis eb 556 556 444 444 444 444, edotaccent 117 556 556 444 444 444 444, egrave e8 556 556 444 444 444 444
eight 38 556 556 500 500 500 500, ellipsis 2026 1000 1000 1000 1000 889 1000, emacron 113 556 556 444 444 444 444, emdash 2014 1000 1000 1000 1000 889 1000
endash 2013 556 556 500 500 500 500, eogonek 119 556 556 444 444 444 444, equal 3d 584 584 564 570 675 570, eth f0 556 611 500 500 500 500
exclam 21 278 333 333 333 333 389, exclamdown a1 333 333 333 333 389 389, f 66 278 333 333 333 278 333, fi fb01 500 611 556 556 500 556
five 35 556 556 500 500 500 500, fl fb02 500 611 556 556 500 556, florin 192 556 556 500 500 500 500, four 34 556 556 500 500 500 500
fraction 2044 167 167 167 167 167 167, g 67 556 611 500 500 500 500, gbreve 11f 556 611 500 500 500 500, gcommaaccent 123 556 611 500 500 500 500
germandbls df 611 611 500 556 500 500, grave 60 333 333 333 333 333 333, greater 3e 584 584 564 570 675 570, greaterequal 2265 549 549 549 549 549 549
guillemotleft ab 556 556 500 500 500 500, guillemotright bb 556 556 500 500 500 500, guilsinglleft 2039 333 333 333 333 333 333, guilsinglright 203a 333 333 333 333 333 333
h 68 556 611 500 556 500 556, hungarumlaut 2dd 333 333 333 333 333 333, hyphen 2d 333 333 333 333 333 333, i 69 222 278 278 278 278 278
iacute ed 278 278 278 278 278 278, icircumflex ee 278 278 278 278 278 278, idieresis ef 278 278 278 278 278 278, igrave ec 278 278 278 278 278 278
imacron 12b 278 278 278 278 278 278, iogonek 12f 222 278 278 278 278 278, j 6a 222 278 278 333 278 278, k 6b 500 556 500 556 444 500
kcommaaccent 137 500 556 500 556 444 500, l 6c 222 278 278 278 278 278, lacute 13a 222 278 278 278 278 278, lcaron 13e 299 400 344 394 300 382
lcommaaccent 13c 222 278 278 278 278 278, less 3c 584 584 564 570 675 570, lessequal 2264 549 549 549 549 549 549, logicalnot ac 584 584 564 570 675 606
lozenge 25ca 471 494 471 494 471 494, lslash 142 222 278 278 278 278 278, m 6d 833 889 778 833 722 778, macron af 333 333 333 333 333 333
minus 2212 584 584 564 570 675 606, mu b5 556 611 500 556 500 576, multiply d7 584 584 564 570 675 570, n 6e 556 611 500 556 500 556
nacute 144 556 611 500 556 500 556, ncaron 148 556 611 500 556 500 556, ncommaaccent 146 556 611 500 556 500 556, nine 39 556 556 500 500 500 500
notequal 2260 549 549 549 549 549 549, ntilde f1 556 611 500 556 500 556, numbersign 23 556 556 500 500 500 500, o 6f 556 611 500 500 500 500
oacute f3 556 611 500 500 500 500, ocircumflex f4 556 611 500 500 500 500, odieresis f6 556 611 500 500 500 500, oe 153 944 944 722 722 667 722
ogonek 2db 333 333 333 333 333 333, ograve f2 556 611 500 500 500 500, ohungarumlaut 151 556 611 500 500 500 500, omacron 14d 556 611 500 500 500 500
one 31 556 556 500 500 500 500, onehalf bd 834 834 750 750 750 750, onequarter bc 834 834 750 750 750 750, onesuperior b9 333 333 300 300 300 300
ordfeminine aa 370 370 276 300 276 266, ordmasculine ba 365 365 310 330 310 300, oslash f8 611 611 500 500 500 500, otilde f5 556 611 500 500 500 500
p 70 556 611 500 556 500 500, paragraph b6 537 556 453 540 523 500, parenleft 28 333 333 333 333 333 333, parenright 29 333 333 333 333 333 333
partialdiff 2202 476 494 476 494 476 494, percent 25 889 889 833 1000 833 833, period 2e 278 278 250 250 250 250, periodcentered b7 278 278 250 250 250 250
perthousand 2030 1000 1000 1000 1000 1000 1000, plus 2b 584 584 564 570 675 570, plusminus b1 584 584 564 570 675 570, q 71 556 611 500 556 500 500
question 3f 556 611 444 500 500 500, questiondown bf 611 611 444 500 500 500, quotedbl 22 355 474 408 555 420 555, quotedblbase 201e 333 500 444 500 556 500
quotedblleft 201c 333 500 444 500 556 500, quotedblright 201d 333 500 444 500 556 500, quoteleft 2018 222 278 333 333 333 333, quoteright 2019 222 278 333 333 333 333
quotesinglbase 201a 222 278 333 333 333 333, quotesingle 27 191 238 180 278 214 278, r 72 333 389 333 444 389 389, racute 155 333 389 333 444 389 389
radical 221a 453 549 453 549 453 549, rcaron 159 333 389 333 444 389 389, rcommaaccent 157 333 389 333 444 389 389, registered ae 737 737 760 747 760 747
ring 2da 333 333 333 333 333 333, s 73 500 556 389 389 389 389, sacute 15b 500 556 389 389 389 389, scaron 161 500 556 389 389 389 389
scedilla 15f 500 556 389 389 389 389, scommaaccent 219 500 556 389 389 389 389, section a7 556 556 500 500 500 500, semicolon 3b 278 333 278 333 333 333
seven 37 556 556 500 500 500 500, six 36 556 556 500 500 500 500, slash 2f 278 278 278 278 278 278, space 20 278 278 250 250 250 250
sterling a3 556 556 500 500 500 500, summation 2211 600 600 600 600 600 600, t 74 278 333 278 333 278 278, tcaron 165 317 389 326 416 300 366
tcommaaccent 163 278 333 278 333 278 278, thorn fe 556 611 500 556 500 500, three 33 556 556 500 500 500 500, threequarters be 834 834 750 750 750 750
threesuperior b3 333 333 300 300 300 300, tilde 2dc 333 333 333 333 333 333, trademark 2122 1000 1000 980 1000 980 1000, two 32 556 556 500 500 500 500
twosuperior b2 333 333 300 300 300 300, u 75 556 611 500 556 500 556, uacute fa 556 611 500 556 500 556, ucircumflex fb 556 611 500 556 500 556
udieresis fc 556 611 500 556 500 556, ugrave f9 556 611 500 556 500 556, uhungarumlaut 171 556 611 500 556 500 556, umacron 16b 556 611 500 556 500 556
underscore 5f 556 556 500 500 500 500, uogonek 173 556 611 500 556 500 556, uring 16f 556 611 500 556 500 556, v 76 500 556 500 500 444 444
w 77 722 778 722 722 667 667, x 78 500 556 500 500 444 500, y 79 500 556 500 500 444 444, yacute fd 500 556 500 500 444 444
ydieresis ff 500 556 500 500 444 444, yen a5 556 556 500 500 500 500, z 7a 500 500 444 444 389 389, zacute 17a 500 500 444 444 389 389
zcaron 17e 500 500 444 444 389 389, zdotaccent 17c 500 500 444 444 389 389, zero 30 556 556 500 500 500 500`;
/** The letters of Symbol and of ZapfDingbats: name, character, width. */
const SYMBOL = `space 20 250, exclam 21 333, universal 2200 713, numbersign 23 500, existential 2203 549, percent 25 833, ampersand 26 778, suchthat 220b 439
parenleft 28 333, parenright 29 333, asteriskmath 2217 500, plus 2b 549, comma 2c 250, minus 2212 549, period 2e 250, slash 2f 278
zero 30 500, one 31 500, two 32 500, three 33 500, four 34 500, five 35 500, six 36 500, seven 37 500
eight 38 500, nine 39 500, colon 3a 278, semicolon 3b 278, less 3c 549, equal 3d 549, greater 3e 549, question 3f 444
congruent 2245 549, Alpha 391 722, Beta 392 667, Chi 3a7 722, Delta 2206 612, Epsilon 395 611, Phi 3a6 763, Gamma 393 603
Eta 397 722, Iota 399 333, theta1 3d1 631, Kappa 39a 722, Lambda 39b 686, Mu 39c 889, Nu 39d 722, Omicron 39f 722
Pi 3a0 768, Theta 398 741, Rho 3a1 556, Sigma 3a3 592, Tau 3a4 611, Upsilon 3a5 690, sigma1 3c2 439, Omega 2126 768
Xi 39e 645, Psi 3a8 795, Zeta 396 611, bracketleft 5b 333, therefore 2234 863, bracketright 5d 333, perpendicular 22a5 658, underscore 5f 500
radicalex 203e 500, alpha 3b1 631, beta 3b2 549, chi 3c7 549, delta 3b4 494, epsilon 3b5 439, phi 3c6 521, gamma 3b3 411
eta 3b7 603, iota 3b9 329, phi1 3d5 603, kappa 3ba 549, lambda 3bb 549, mu b5 576, nu 3bd 521, omicron 3bf 549
pi 3c0 549, theta 3b8 521, rho 3c1 549, sigma 3c3 603, tau 3c4 439, upsilon 3c5 576, omega1 3d6 713, omega 3c9 686
xi 3be 493, psi 3c8 686, zeta 3b6 494, braceleft 7b 480, bar 7c 200, braceright 7d 480, similar 223c 549, Euro 20ac 750
Upsilon1 3d2 620, minute 2032 247, lessequal 2264 549, fraction 2044 167, infinity 221e 713, florin 192 500, club 2663 753, diamond 2666 753
heart 2665 753, spade 2660 753, arrowboth 2194 1042, arrowleft 2190 987, arrowup 2191 603, arrowright 2192 987, arrowdown 2193 603, degree b0 400
plusminus b1 549, second 2033 411, greaterequal 2265 549, multiply d7 549, proportional 221d 713, partialdiff 2202 494, bullet 2022 460, divide f7 549
notequal 2260 549, equivalence 2261 549, approxequal 2248 549, ellipsis 2026 1000, arrowvertex 23d0 603, arrowhorizex 23af 1000, carriagereturn 21b5 658, aleph 2135 823
Ifraktur 2111 686, Rfraktur 211c 795, weierstrass 2118 987, circlemultiply 2297 768, circleplus 2295 768, emptyset 2205 823, intersection 2229 768, union 222a 768
propersuperset 2283 713, reflexsuperset 2287 713, notsubset 2284 713, propersubset 2282 713, reflexsubset 2286 713, element 2208 713, notelement 2209 713, angle 2220 768
gradient 2207 713, registerserif ae 790, copyrightserif a9 790, trademarkserif 2122 890, product 220f 823, radical 221a 549, dotmath 22c5 250, logicalnot ac 713
logicaland 2227 603, logicalor 2228 603, arrowdblboth 21d4 1042, arrowdblleft 21d0 987, arrowdblup 21d1 603, arrowdblright 21d2 987, arrowdbldown 21d3 603, lozenge 25ca 494
angleleft 2329 329, registersans ae 790, copyrightsans a9 790, trademarksans 2122 786, summation 2211 713, parenlefttp 239b 384, parenleftex 239c 384, parenleftbt 239d 384
bracketlefttp 23a1 384, bracketleftex 23a2 384, bracketleftbt 23a3 384, bracelefttp 23a7 494, braceleftmid 23a8 494, braceleftbt 23a9 494, braceex 23aa 494, angleright 232a 329
integral 222b 274, integraltp 2320 686, integralex 23ae 686, integralbt 2321 686, parenrighttp 239e 384, parenrightex 239f 384, parenrightbt 23a0 384, bracketrighttp 23a4 384
bracketrightex 23a5 384, bracketrightbt 23a6 384, bracerighttp 23ab 494, bracerightmid 23ac 494, bracerightbt 23ad 494, apple f8ff 790`;
const DINGBATS = `space 20 278, a1 2701 974, a2 2702 961, a202 2703 974, a3 2704 980, a4 260e 719, a5 2706 789, a119 2707 790, a118 2708 791, a117 2709 690
a11 261b 960, a12 261e 939, a13 270c 549, a14 270d 855, a15 270e 911, a16 270f 933, a105 2710 911, a17 2711 945, a18 2712 974, a19 2713 755
a20 2714 846, a21 2715 762, a22 2716 761, a23 2717 571, a24 2718 677, a25 2719 763, a26 271a 760, a27 271b 759, a28 271c 754, a6 271d 494
a7 271e 552, a8 271f 537, a9 2720 577, a10 2721 692, a29 2722 786, a30 2723 788, a31 2724 788, a32 2725 790, a33 2726 793, a34 2727 794
a35 2605 816, a36 2729 823, a37 272a 789, a38 272b 841, a39 272c 823, a40 272d 833, a41 272e 816, a42 272f 831, a43 2730 923, a44 2731 744
a45 2732 723, a46 2733 749, a47 2734 790, a48 2735 792, a49 2736 695, a50 2737 776, a51 2738 768, a52 2739 792, a53 273a 759, a54 273b 707
a55 273c 708, a56 273d 682, a57 273e 701, a58 273f 826, a59 2740 815, a60 2741 789, a61 2742 789, a62 2743 707, a63 2744 687, a64 2745 696
a65 2746 689, a66 2747 786, a67 2748 787, a68 2749 713, a69 274a 791, a70 274b 785, a71 25cf 791, a72 274d 873, a73 25a0 761, a74 274f 762
a203 2750 762, a75 2751 759, a204 2752 759, a76 25b2 892, a77 25bc 892, a78 25c6 788, a79 2756 784, a81 25d7 438, a82 2758 138, a83 2759 277
a84 275a 415, a97 275b 392, a98 275c 392, a99 275d 668, a100 275e 668, a89 2768 390, a90 2769 390, a93 276a 317, a94 276b 317, a91 276c 276
a92 276d 276, a205 276e 509, a85 276f 509, a206 2770 410, a86 2771 410, a87 2772 234, a88 2773 234, a95 2774 334, a96 2775 334, a101 2761 732
a102 2762 544, a103 2763 544, a104 2764 910, a106 2765 667, a107 2766 760, a108 2767 760, a112 2663 776, a111 2666 595, a110 2665 694, a109 2660 626
a120 2460 788, a121 2461 788, a122 2462 788, a123 2463 788, a124 2464 788, a125 2465 788, a126 2466 788, a127 2467 788, a128 2468 788, a129 2469 788
a130 2776 788, a131 2777 788, a132 2778 788, a133 2779 788, a134 277a 788, a135 277b 788, a136 277c 788, a137 277d 788, a138 277e 788, a139 277f 788
a140 2780 788, a141 2781 788, a142 2782 788, a143 2783 788, a144 2784 788, a145 2785 788, a146 2786 788, a147 2787 788, a148 2788 788, a149 2789 788
a150 278a 788, a151 278b 788, a152 278c 788, a153 278d 788, a154 278e 788, a155 278f 788, a156 2790 788, a157 2791 788, a158 2792 788, a159 2793 788
a160 2794 894, a161 2192 838, a163 2194 1016, a164 2195 458, a196 2798 748, a165 2799 924, a192 279a 748, a166 279b 918, a167 279c 927, a168 279d 928
a169 279e 928, a170 279f 834, a171 27a0 873, a172 27a1 828, a173 27a2 924, a162 27a3 924, a174 27a4 917, a175 27a5 930, a176 27a6 931, a177 27a7 463
a178 27a8 883, a179 27a9 836, a193 27aa 836, a180 27ab 867, a199 27ac 867, a181 27ad 696, a200 27ae 696, a182 27af 874, a201 27b1 874, a183 27b2 760
a184 27b3 946, a197 27b4 771, a185 27b5 865, a194 27b6 771, a198 27b7 888, a186 27b8 967, a195 27b9 888, a187 27ba 831, a188 27bb 873, a189 27bc 927
a190 27bd 970, a191 27be 918`;

function codesOf(list: string): readonly string[] {
  const names = new Array<string>(256).fill('.notdef');
  let code = 0;
  for (const word of list.split(/\s+/)) {
    if (/^\d+$/.test(word)) code = Number(word);
    else names[code++] = word;
  }
  return names;
}
/** The letter each code stands for in the encodings a program can ask for by name, and in the two fonts that have their own. */
export const ENCODINGS: Readonly<Record<keyof typeof CODES, readonly string[]>> = {
  Standard: codesOf(CODES.Standard),
  ISOLatin1: codesOf(CODES.ISOLatin1),
  Symbol: codesOf(CODES.Symbol),
  ZapfDingbats: codesOf(CODES.ZapfDingbats),
};

interface Known {
  character: string;
  widths: readonly number[];
}
const tableOf = (rows: string): Map<string, Known> =>
  new Map(
    rows.split(/\s*[,\n]\s*/).map((row) => {
      const [name, character, ...widths] = row.split(' ') as [string, string, ...string[]];
      return [name, { character: String.fromCodePoint(parseInt(character, 16)), widths: widths.map(Number) }];
    }),
  );
const text = tableOf(TEXT);
const symbol = tableOf(SYMBOL);
const dingbats = tableOf(DINGBATS);

/** The character a letter's name stands for: `eacute` → é, `uni20AC` → €. */
export function characterOf(name: string): string | undefined {
  const known = (text.get(name) ?? symbol.get(name) ?? dingbats.get(name))?.character;
  if (known) return known;
  const coded = /^uni((?:[0-9A-F]{4})+)$/.exec(name)?.[1] ?? /^u([0-9A-F]{4,6})$/.exec(name)?.[1];
  if (coded) {
    const points = name.startsWith('uni') ? (coded.match(/.{4}/g) ?? []) : [coded];
    return String.fromCodePoint(...points.map((point) => parseInt(point, 16)).filter((point) => point <= 0x10ffff));
  }
  // `a.sc` is a form of `a`.
  const cut = name.indexOf('.');
  return cut > 0 ? characterOf(name.slice(0, cut)) : undefined;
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
  if (family === 'Symbol') return (letter) => symbol.get(letter)?.widths[0];
  if (family === 'ZapfDingbats') return (letter) => dingbats.get(letter)?.widths[0];
  const bold = style.startsWith('Bold') ? 1 : 0;
  const column = family.startsWith('Times') ? 2 + bold + (/Italic|Oblique/.test(style) ? 2 : 0) : bold;
  return (letter) => text.get(letter)?.widths[column];
}

/** A width to go by when a font's own widths are not known: those of Helvetica, or of a typewriter. */
export function roughWidthsOf(font: string): Widths {
  return /courier|mono|consol|typewriter/i.test(font) ? () => 600 : (letter) => text.get(letter)?.widths[0];
}
