import type { BuurtPath } from "./buurtkaartPaths";

export interface HoogeveenWijkPreset {
  id: string;
  naam: string;
  slug: string;
  type: "wijk" | "dorp" | "kern";
  cbsWijkCode: string;
  korteOmschrijving: string;
  keywords: string[];
  svgPath: BuurtPath;
}

/**
 * Backward-compatible mapping from earlier schematic Hoogeveen slugs to the
 * exact 32 GeoJSON neighborhood & village slugs of Gemeente Hoogeveen.
 */
export const HOOGEVEEN_LEGACY_SLUG_MAP: Record<string, string> = {
  "centrum-hoogeveen": "centrum",
  "hoogeveen-centrum": "centrum",
  "hoogeveen-west": "west",
  "hoogeveen-oost": "oost",
  "hoogeveen-noord": "noord",
  "hoogeveen-noord-bentinckspark": "bentinckspark",
  "hoogeveen-zuid": "zuid",
  "steenbergerweiden-kinholt": "steenbergerweiden",
  "buitenvaart-industrie": "industriegebied-buitenvaart",
  "nieuw-moscou-zuideropgaande": "zuideropgaande-nieuw-moscou",
  "de-weide": "schoonvelde",
};

/**
 * Exact EPSG:3857 Web Mercator vector map & neighborhood/village preset for Gemeente Hoogeveen (Drenthe).
 * Derived directly from the 32 official GeoJSON polygons of Gemeente Hoogeveen.
 * ViewBox: "0 0 700 736"
 */
export const HOOGEVEEN_MAP_VIEWBOX = "0 0 700 736";

export const HOOGEVEEN_WIJKEN_PRESET: HoogeveenWijkPreset[] = [
  {
    "id": "hgv-alteveer",
    "naam": "Alteveer",
    "slug": "alteveer",
    "type": "dorp",
    "cbsWijkCode": "WK011853",
    "korteOmschrijving": "Dorp in het zuiden van gemeente Hoogeveen tussen Hoogeveen en Kerkenveld.",
    "keywords": [
      "alteveer",
      "jan haarstraat",
      "beukerswijk",
      "alteveer hoogeveen",
      "kerkenveld"
    ],
    "svgPath": {
      "id": "hgv-alteveer",
      "name": "Alteveer",
      "slug": "alteveer",
      "d": "M229.9 447.5L250.2 449.7L254.5 449.9L258.2 449.9L265 449.4L270 448.9L277.3 447.7L282.6 446.1L285.9 444.8L280.4 530.7L257.6 529.5L255.8 529.4L249.7 529L242.4 528.6L238.7 528.3L236.4 528.2L233.5 527.9L233.4 527.9L233 527.9L232.5 527.8L232.4 527.8L231.6 527.8L229.4 527.7L228.6 527.6L228.1 527.5L225.1 526.8L225 526.7L224.8 526.7L224.5 526.6L223.1 526.4L222 526.4L221.2 526.4L220.4 526.5L216.5 527.1L202.4 529.4L202 529.5L200.6 529.7L192.3 531L192.2 530.6L192.2 530.5L192 529.7L191.8 528.4L191.3 525L190.8 522L190.1 522.1L187.1 522.6L184.6 523L180.9 523.6L177.9 524.2L177.5 524.2L174.8 524.6L171.5 525.2L170.6 525.3L169.4 525.5L164.4 526.3L161.7 526.8L160 527.1L159.9 527.1L159.8 527.1L159.6 527.1L159.4 527.2L159.3 527.2L157.9 527.4L154.9 527.9L152.7 528.3L150 528.8L150.1 528.1L150.3 527.2L150.4 526.4L150.6 525.7L150.7 525.1L150.8 524.4L151 523.6L151.1 522.9L151.3 522L151.4 521.7L151.5 521.3L151.7 520.6L151.8 519.9L152 519.3L152.1 518.7L152.3 518.1L152.5 517.3L152.7 516.4L153 515.7L153 515.3L153.2 514.7L153.4 514.1L153.6 513.5L153.8 512.9L154.1 511.8L154.3 511.3L154.4 510.8L154.6 510.4L154.7 509.9L155.1 508.9L155.2 508.4L155.5 507.7L155.7 506.9L156 506.1L156.3 505.3L156.6 504.6L156.9 503.8L157.2 503L157.6 502L156.8 496.5L156.7 495.6L156.7 495.5L155.8 489.1L155.7 488.6L155.7 488.5L155.7 488.4L155.7 488.3L154.8 482.5L154.6 481.3L154.5 480.5L154.5 480.4L153.5 474.1L154 473L154.3 472.2L154.6 471.5L154.9 470.9L155.3 470.1L155.8 469L156.3 467.9L156.7 467L157 466.2L157.1 466.1L157.1 466L160.6 460L165.7 456.9L168.1 455.5L169.8 454.6L171.1 454L172.7 453.3L176 452.3L176.7 452L177.1 451.8L178.3 451.2L179 450.8L179.6 450.5L180.2 450.1L182.6 448.1L187.7 443Z",
      "opacity": 0.18,
      "weight": 2
    }
  },
  {
    "id": "hgv-bentinckspark",
    "naam": "Bentinckspark",
    "slug": "bentinckspark",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Sport-, onderwijs- en recreatiecampus in Hoogeveen met sportpark, scholen en zwembad De Dolfijn.",
    "keywords": [
      "bentinckspark",
      "sportveldenweg",
      "de dolfijn",
      "zwembad de dolfijn",
      "roelof van echten",
      "alfa-college"
    ],
    "svgPath": {
      "id": "hgv-bentinckspark",
      "name": "Bentinckspark",
      "slug": "bentinckspark",
      "d": "M308.4 365.6L308.4 366L306.2 381L305.3 387.4L305 389.7L304.9 390.6L304.9 393.7L304.8 400.9L288.9 400.7L282.4 400.6L279.6 400.4L277 400.2L272.2 399.8L268.6 399.4L268.7 398.7L269.3 396L270.5 362.9Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-centrum",
    "naam": "Centrum",
    "slug": "centrum",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Stadscentrum van Hoogeveen met Hoofdstraat, Raadhuisplein, De Tamboer, De Wielewaal en winkelgebied.",
    "keywords": [
      "centrum hoogeveen",
      "hoogeveen centrum",
      "hoofdstraat",
      "raadhuisplein",
      "de tamboer",
      "cascadepark",
      "de wielewaal",
      "binnenstad hoogeveen",
      "kruisstraat",
      "grote kerkstraat"
    ],
    "svgPath": {
      "id": "hgv-centrum",
      "name": "Centrum",
      "slug": "centrum",
      "d": "M233 360.2L242.8 361.1L242.6 367.2L243.2 370.2L242.9 375L246.2 375.2L245.3 387.5L245 393.3L244.5 400.1L244.4 400.1L239.5 400.8L236.9 401.3L233.9 401.8L227.3 403.2L219.7 404.1L219.6 401.7L223.1 401.5L224.1 400.1L227.6 399.6L228.2 398.8L231 398.3L230.5 392.8L230.2 385.2L229.6 385.2L229.6 384.1L230.6 384L230.3 377.6L230.2 370.7L229.5 370.7L229.5 369.2L229 369.2L229 364.9L230.2 364.9L230.3 360.1Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-elim",
    "naam": "Elim",
    "slug": "elim",
    "type": "dorp",
    "cbsWijkCode": "WK011853",
    "korteOmschrijving": "Hecht dorp in het zuidoosten van gemeente Hoogeveen met sterke dorpsgemeenschap.",
    "keywords": [
      "elim",
      "dorpsstraat elim",
      "carstensdijk",
      "perebomenweg",
      "het hoekje elim",
      "sc elim"
    ],
    "svgPath": {
      "id": "hgv-elim",
      "name": "Elim",
      "slug": "elim",
      "d": "M598.5 602.1L601.4 602.3L600.4 617.4L598.4 617.3L597.5 629.6L595.2 630.1L593.8 630.5L593.7 630.5L591.2 631.1L590.9 631.1L585.4 632.4L577.9 634L577.3 634.2L572.1 635.3L572 635.3L569.5 635.9L567.3 636.4L566.9 636.5L562.7 637.4L557.7 638.6L556.2 638.9L554.5 639.3L553.7 639.5L544.9 641.5L543.7 641.7L542.7 641.9L541.8 642.1L536 643.5L533.6 644L533.3 644.1L531.8 644.4L531.8 644.5L531.5 644.5L527.9 645.4L527.8 645.4L527.3 645.5L519.7 647.2L514.3 648.5L514.2 648.5L505.8 650.4L505.5 650.5L504.7 650.6L501.1 651.5L497 652.4L494.9 652.9L494.8 652.9L493.9 653.1L493.7 653.1L482 655.8L479.2 656.4L478.8 656.5L473.8 657.6L473.2 657.7L469.2 658.7L466.2 659.3L466.1 659.4L458.8 661L457.5 661.3L457.4 661.3L453.3 662.2L452.9 662.3L452.4 662.4L450.4 662.9L448.7 663.8L448.6 663.9L447.6 664.4L441.5 667.6L438 669.5L437.9 669.5L435.8 670.6L407.7 668.9L413.2 571.4L416.3 516.6L449.7 518.4L462.5 519.3L469.4 520.3L598 528.5L596.4 550.7L595.1 568.7L600.4 569.1L599.6 583.5Z",
      "opacity": 0.18,
      "weight": 2
    }
  },
  {
    "id": "hgv-erflanden",
    "naam": "Erflanden",
    "slug": "erflanden",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Moderne nieuwbouwwijk aan de zuidwestzijde van Hoogeveen met ruime opzet en groene lanen.",
    "keywords": [
      "erflanden",
      "de erflanden",
      "zuidwest hoogeveen",
      "erflandenlaan",
      "kinholtsweg"
    ],
    "svgPath": {
      "id": "hgv-erflanden",
      "name": "Erflanden",
      "slug": "erflanden",
      "d": "M148.5 439.2L167.4 440.9L167.8 440.9L168.1 440.9L187.7 443L182.6 448.1L180.2 450.1L179.6 450.5L179 450.8L178.3 451.2L177.1 451.8L176.7 452L176 452.3L172.7 453.3L171.1 454L169.8 454.6L168.1 455.5L165.7 456.9L160.6 460L157.1 466L151.4 466.3L148.7 466.4L141 467.1L135.3 467.6L133.9 467.8L127.4 468.6L126 468.7L113.8 470.1L113.8 470L113.2 470.1L112.9 470.2L112.4 470.2L112.5 467.8L112.8 465.6L113.1 464.2L113.7 462.2L114 459.9L114.5 451.9L115.5 437.8L115.7 436.2Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-fluitenberg",
    "naam": "Fluitenberg",
    "slug": "fluitenberg",
    "type": "dorp",
    "cbsWijkCode": "WK011852",
    "korteOmschrijving": "Groen esdorp direct ten noordwesten van de stad Hoogeveen.",
    "keywords": [
      "fluitenberg",
      "fluitenbergerweg",
      "oude fluitenbergerweg",
      "zevenberg",
      "fluitenbergse"
    ],
    "svgPath": {
      "id": "hgv-fluitenberg",
      "name": "Fluitenberg",
      "slug": "fluitenberg",
      "d": "M195.8 307.6L196.6 310.8L197.1 313.5L197.2 313.9L197.7 317.5L197.8 318.5L198 320.9L198.2 324.3L198.2 326.3L198.2 329.2L198.1 331.2L197.7 337.1L197.1 344.8L196 358.2L192.1 359.5L159.2 370.5L158.8 370.6L135 378.6L117.2 384.5L88 394.3L50.6 406.8L51 406.3L51.1 406.1L51.3 405.8L51.8 402.9L51.3 402.7L47.8 401.2L47.5 400.6L44.2 394L43.9 393.3L41.2 387.9L39.2 383.9L29.2 363.9L40.6 360L52.1 356.1L58.1 354L61.6 352.9L64.6 351.8L67.3 350.9L67.5 350.8L69.2 350.3L71.1 349.6L71 349.3L69.5 345.4L69.4 345.1L67.4 339.9L65.3 334.4L63.1 328.6L60.9 322.8L58.6 316.7L54.1 304.7L54 304.6L69.1 297.8L76.5 294.4L76.7 294L76.9 293.2L77.3 291.7L77.1 291.2L77 290.9L76.5 289.7L74.4 284.2L101.5 267.7L105.1 274.3L164.3 238.2L167.8 230.9L171.7 244L171.9 244.4L192.9 298.7L194.4 302.7L194.7 303.5L195 304.7Z",
      "opacity": 0.18,
      "weight": 2
    }
  },
  {
    "id": "hgv-grittenhof",
    "naam": "Grittenhof",
    "slug": "grittenhof",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Groene woonbuurt in het westen van Hoogeveen, onderdeel van wijk De Weide.",
    "keywords": [
      "grittenhof",
      "de weide",
      "grittenhof hoogeveen",
      "de weide noord"
    ],
    "svgPath": {
      "id": "hgv-grittenhof",
      "name": "Grittenhof",
      "slug": "grittenhof",
      "d": "M195.2 367.9L195 371.8L195 373.9L195 376L195 377.1L186.7 377.2L177.7 377.4L177 377.4L176.1 377.5L175.2 377.6L174.4 377.8L174.1 377.9L173.5 378.2L172.8 378.5L163.4 384L162.7 384.3L162.2 384.4L161.7 384.5L160.5 384.5L159.6 384.5L159.2 370.5L192.1 359.5L196 358.2Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-hollandscheveld",
    "naam": "Hollandscheveld",
    "slug": "hollandscheveld",
    "type": "dorp",
    "cbsWijkCode": "WK011854",
    "korteOmschrijving": "Grootste buitendorp van de gemeente Hoogeveen met rijk verenigingsleven en recreatieplas Schoonhoven.",
    "keywords": [
      "hollandscheveld",
      "het hoekje",
      "hendrik raakweg",
      "schoonhoven",
      "recreatieplas schoonhoven",
      "zuideropgaande hollandscheveld",
      "r.b.c.",
      "het korenveld"
    ],
    "svgPath": {
      "id": "hgv-hollandscheveld",
      "name": "Hollandscheveld",
      "slug": "hollandscheveld",
      "d": "M346.7 471.7L347.4 462.9L373.4 464.3L373.6 462.1L374.1 454.8L374.9 444L376.2 423.9L403.1 425.5L403.8 425.5L430.5 426.5L436.4 426.7L445.2 427.2L468.3 429L479 429.8L484.3 430.2L489.9 430.9L495.2 431.6L497.5 431.9L500.3 432.2L507.6 432.9L508.1 432.9L574.3 437.8L574.4 436.3L583.2 436.8L591.6 437.4L598.7 437.9L599.5 437.9L607 438.4L607.3 438.4L605.4 485.5L603.8 525.1L598.2 524.8L598 528.5L469.4 520.3L462.5 519.3L449.7 518.4L416.3 516.6L410.4 516.2L400.9 515.6L400.7 520.5L393.8 520L393.4 526.7L399.5 527.1L392.1 668L384.8 667.5L385 662.3L385.3 654.5L385.7 644.3L385.8 641.5L385.8 640.1L385.9 636.8L386.1 632.7L386.2 630.2L386.1 630.2L378.7 629.8L377.4 629.8L377.3 629.8L373.4 629.5L370.8 629.4L370.7 629.4L363.8 629L359.3 628.7L344.2 627.8L343.8 627.8L343.6 627.8L338.2 627.5L330.6 627.1L329.2 627L327.5 626.9L322.1 626.5L321.6 626.5L317.1 626.2L315.8 626.1L314.8 626.1L308.7 625.7L307.6 625.6L305 625.5L304.9 625.5L304.2 625.4L302.1 625.3L296.8 625L296.8 624.9L297.4 615.1L295.9 615L294.5 615L294.5 614.8L292.1 614.6L288.6 614.4L285.3 614.1L277.4 613.6L276.7 613.5L276.6 613.5L276.7 613.1L276.7 611.9L276.7 610.9L276.8 608.8L276.9 605.4L276.9 605.2L277 602.3L277.1 599.1L277.1 599L277.1 598.7L277.1 598.6L277.2 595.3L277.3 591.8L277.3 591.3L277.3 589L277.4 587.2L277.5 585.1L277.5 583.1L277.5 582.5L277.6 580.1L277.7 577.5L277.7 577.4L277.7 577.3L278.1 577.3L278.2 577.3L278.8 577.3L278.8 574.7L278.2 574.7L278.1 574.7L277.8 574.7L275.2 574.7L274 574.6L269.7 574.5L269.3 574.5L265.9 574.4L265.7 574.4L265.6 574.4L262.6 574.4L262.3 574.4L259.3 574.3L259.1 574.3L255 574.2L254.9 574.2L254.7 574.2L254.4 574.2L254.4 573.4L254.6 570.8L254.8 567.9L255 565.2L255.2 563.4L255.4 560.1L255.4 560L255.4 559.8L255.5 559.1L255.7 556.9L255.8 555.2L255.9 552.9L256.1 550.3L256.1 550.2L256.1 550.1L256.1 550L256.3 547.6L256.4 545.8L256.5 545L256.6 543.3L256.6 543.2L256.7 541.2L256.8 541.1L256.9 539.3L256.9 539.2L257 537.4L257 537.2L257.2 534.8L257.2 534.6L257.4 532.1L257.6 529.8L257.6 529.5L280.4 530.7L285.9 444.8L288.3 443.8L308 469.6Z",
      "opacity": 0.18,
      "weight": 2
    }
  },
  {
    "id": "hgv-industriegebied-buitenvaart",
    "naam": "Industriegebied Buitenvaart",
    "slug": "industriegebied-buitenvaart",
    "type": "wijk",
    "cbsWijkCode": "WK011862",
    "korteOmschrijving": "Bedrijventerrein Buitenvaart aan de zuidoostzijde van Hoogeveen langs de A37 en het vliegveld.",
    "keywords": [
      "buitenvaart",
      "industriegebied buitenvaart",
      "bedrijventerrein buitenvaart",
      "vliegveld hoogeveen",
      "a37 hoogeveen",
      "plesmanstraat"
    ],
    "svgPath": {
      "id": "hgv-industriegebied-buitenvaart",
      "name": "Industriegebied Buitenvaart",
      "slug": "industriegebied-buitenvaart",
      "d": "M345.1 407.6L345.4 407.9L345.6 408.1L345.8 408.5L346.3 409.3L346.8 410.2L347.4 411.4L347.9 412.5L348.2 413.7L348.6 416.7L348.6 421.1L348.6 422.3L376.2 423.9L374.9 444L374.1 454.8L373.6 462.1L373.4 464.3L347.4 462.9L346.7 471.7L308 469.6L288.3 443.8L289.5 443.3L292.2 441.8L298.4 438.1L326.1 420.3L344.7 407.9L345 407.5Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-industriegebied-noord",
    "naam": "Industriegebied Noord",
    "slug": "industriegebied-noord",
    "type": "wijk",
    "cbsWijkCode": "WK011862",
    "korteOmschrijving": "Bedrijventerrein De Wieken en Industriegebied Noord aan de noordoostzijde van Hoogeveen.",
    "keywords": [
      "industriegebied noord",
      "de wieken",
      "bedrijventerrein de wieken",
      "industrieterrein noord",
      "zeppelinstraat",
      "stephensonstraat"
    ],
    "svgPath": {
      "id": "hgv-industriegebied-noord",
      "name": "Industriegebied Noord",
      "slug": "industriegebied-noord",
      "d": "M255.8 313.4L264.9 315.6L266.6 315.9L269.5 316.3L294.1 318.9L295.5 319L296.4 319.2L297.6 319.6L299 320.2L300.4 321L301 321.6L302 322.5L302.7 323.5L306.5 328.8L306.8 329.4L312.7 326.3L315.6 324.5L334.4 314.3L356.4 302.2L360.6 322.4L360.9 323.2L364.5 340.4L394.1 339.8L400.7 355.1L401.9 355.1L401.4 360.2L401 365.2L400.3 368.8L381.1 367.6L381.1 367.4L375.1 367L374.8 370L359.1 368.9L358.5 368.8L353.7 368.4L345.4 367.7L308.4 365.6L270.5 362.9L269.4 362.8L248.9 361.6L248.7 356.2L250.8 356.2L251.2 347.4L245.4 346.7L233.6 347.1L233.6 336.8L233.7 334.1L233.7 331.9L233.6 331.6L238.7 329.2L238.1 327.6L245.9 323.8L241.9 322.3L240.6 319.6L234.7 322.5L235.2 321.6L235.8 320.4L236.6 318.8L237 317.9L237.2 317.4L238 315.1L238.1 314.6L238.6 313L239.4 309.5L240.4 309.8Z",
      "opacity": 0.18,
      "weight": 2
    }
  },
  {
    "id": "hgv-industriegebied-toldijk",
    "naam": "Industriegebied Toldijk",
    "slug": "industriegebied-toldijk",
    "type": "wijk",
    "cbsWijkCode": "WK011862",
    "korteOmschrijving": "Bedrijventerrein Toldijk aan de noordwestelijke toegang van Hoogeveen nabij de A28.",
    "keywords": [
      "toldijk",
      "industriegebied toldijk",
      "bedrijventerrein toldijk",
      "toldijk hoogeveen",
      "a28 hoogeveen"
    ],
    "svgPath": {
      "id": "hgv-industriegebied-toldijk",
      "name": "Industriegebied Toldijk",
      "slug": "industriegebied-toldijk",
      "d": "M233.4 308.3L236.7 308.9L239.4 309.5L238.6 313L238.1 314.6L238 315.1L237.2 317.4L237 317.9L236.6 318.8L235.8 320.4L235.2 321.6L234.7 322.5L234.2 323.4L232.9 325.2L231.5 327L225 333.6L217.8 341.1L212.2 346.9L209.4 349.7L207.1 351.7L205.4 353.1L205.2 353.2L204.1 354.1L202.4 355.3L201.4 355.9L199.4 356.9L197.8 357.6L196 358.2L197.1 344.8L197.7 337.1L198.1 331.2L198.2 329.2L198.2 326.3L198.2 324.3L198 320.9L197.8 318.5L197.7 317.5L197.2 313.9L207.6 312L219.4 309.7L226 308.3L228.4 308L230.7 308Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-kattouw",
    "naam": "Kattouw",
    "slug": "kattouw",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Rustige woonbuurt in het zuidwesten van Hoogeveen binnen wijk De Weide.",
    "keywords": [
      "kattouw",
      "de weide",
      "kattouw hoogeveen",
      "eisenhowerlaan"
    ],
    "svgPath": {
      "id": "hgv-kattouw",
      "name": "Kattouw",
      "slug": "kattouw",
      "d": "M148.5 439.2L115.7 436.2L116.2 430.4L115.8 429.4L145.2 416.5L146.6 415.9L148.9 415.6Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-kinholt",
    "naam": "Kinholt",
    "slug": "kinholt",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Groene woonbuurt aan de westzijde van Hoogeveen nabij Fluitenberg en De Weide.",
    "keywords": [
      "kinholt",
      "de weide",
      "kinholtsweg",
      "kinholt hoogeveen"
    ],
    "svgPath": {
      "id": "hgv-kinholt",
      "name": "Kinholt",
      "slug": "kinholt",
      "d": "M159.6 384.5L156.6 384.5L155.7 384.5L155 384.6L154.5 384.8L153.9 385.1L151.8 386.7L150.5 387.7L149.6 388.2L141.3 390.9L138.9 392L136.5 391.8L135.4 391.7L131.7 393.2L127.5 396.3L125.4 397L121.1 400.3L119.7 402.3L118.2 403.5L117 399.2L107.9 405.8L106.5 407.8L104.8 408L99.5 402.2L96.7 402.6L88 394.3L117.2 384.5L135 378.6L158.8 370.6L159.2 370.5Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-krakeel",
    "naam": "Krakeel",
    "slug": "krakeel",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Levendige woonwijk in Hoogeveen-Oost met winkelcentrum en MFC De Magneet.",
    "keywords": [
      "krakeel",
      "de magneet",
      "grote beer",
      "kleine beer",
      "orion",
      "winkelcentrum krakeel",
      "zuiderspui"
    ],
    "svgPath": {
      "id": "hgv-krakeel",
      "name": "Krakeel",
      "slug": "krakeel",
      "d": "M345.4 367.7L353.7 368.4L353 385.6L351.9 394.6L350.2 399.5L345 407.5L344.8 407.2L344.5 406.9L344.2 406.5L343.3 405.7L342.5 405L341.7 404.4L340.8 403.9L340.2 403.5L339.3 403L338.2 402.5L337.1 402.1L335.9 401.8L334.5 401.5L333.2 401.3L332.2 401.3L319.5 401.1L305.6 400.9L304.8 400.9L304.9 393.7L304.9 390.6L305 389.7L305.3 387.4L306.2 381L308.4 366L308.4 365.6Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-nieuweroord",
    "naam": "Nieuweroord",
    "slug": "nieuweroord",
    "type": "dorp",
    "cbsWijkCode": "WK011857",
    "korteOmschrijving": "Veenkoloniaal dorp aan de oostzijde van gemeente Hoogeveen richting Midden-Drenthe.",
    "keywords": [
      "nieuweroord",
      "middenraai",
      "nieuweroordseweg",
      "verlengde middenraai",
      "de kolonie"
    ],
    "svgPath": {
      "id": "hgv-nieuweroord",
      "name": "Nieuweroord",
      "slug": "nieuweroord",
      "d": "M518.5 383.7L525.9 384.1L536.1 384.8L546.5 385.4L556.8 386L566.7 386.6L574.6 387.1L575.7 387.1L576.6 387.1L577.2 387.1L577.2 387.4L577.2 387.7L577.1 388.3L576.9 392L576.8 394.9L576.6 397.8L576.4 400.7L576.3 403.7L576.1 406.8L575.9 409.7L575.8 412.8L575.7 413.1L575.4 419.1L575.4 419.2L575.4 419.7L575.3 421.1L574.7 430L574.6 432.6L574.6 432.7L574.6 432.9L574.4 436.3L574.3 437.8L508.1 432.9L507.6 432.9L500.3 432.2L497.5 431.9L495.2 431.6L489.9 430.9L484.3 430.2L479 429.8L468.3 429L445.2 427.2L436.4 426.7L430.5 426.5L431.6 404.5L445.6 405.2L447.3 379.2L438.2 378.7L452.7 324.3L456 312.2L456 312.1L456.8 311L457.4 309.7L457.9 308.4L458.4 306.1L464.1 283.2L464.7 283.3L466.1 283.5L467.8 283.7L468.1 283.8L468.2 283.8L468.6 283.9L468.9 284L469 284L469.1 284.1L469.3 284.1L469.5 284.2L469.8 284.4L470.2 284.6L470.5 284.8L471.2 285.2L474.8 287.5L478.5 289.8L480.7 291.3L481.7 291.9L484 293.4L487.6 295.6L491.2 297.9L494.8 300.2L497.7 302.1L502 304.8L502.2 304.9L505.5 307L508.2 308.8L508.8 309.1L508.9 309.2L509.1 309.3L509.3 309.4L509.4 309.4L509.6 309.3L509.7 309.2L510.3 308.2L510.6 307.8L511.6 306.2L512 306.5L512.5 306.8L512.6 306.8L516.9 309.6L520.2 311.7L524.4 314.4L546.5 328.6L547 328.9L547.8 327.6L550.4 329.2L547.7 333.4L546.5 335.3L545.8 336.4L545.5 336.8L545.5 336.9L541.5 343.1L537.5 349.4L534.3 354.4L531.1 359.5L528.6 363.4L525.8 367.8L523.2 371.9L521 375.4L520.6 376L519.7 377.5L518.7 379L518.8 379L518.8 379.5L518.6 382.5L518.6 382.6L518.6 383L518.6 383.1L518.5 383.3Z",
      "opacity": 0.18,
      "weight": 2
    }
  },
  {
    "id": "hgv-nieuwlande",
    "naam": "Nieuwlande",
    "slug": "nieuwlande",
    "type": "dorp",
    "cbsWijkCode": "WK011856",
    "korteOmschrijving": "Historisch verzetsdorp aan de oostgrens van gemeente Hoogeveen.",
    "keywords": [
      "nieuwlande",
      "brugstraat nieuwlande",
      "boerdijk",
      "onderduikersmuseum",
      "johannes post",
      "de brug"
    ],
    "svgPath": {
      "id": "hgv-nieuwlande",
      "name": "Nieuwlande",
      "slug": "nieuwlande",
      "d": "M612.8 626.2L612.5 626.3L611.9 626.4L611.8 626.4L609.9 626.8L609.7 626.9L609.2 627L608.2 627.2L607.5 627.4L607.4 627.4L604 628.2L602.9 628.4L602.4 628.5L601.4 628.8L601 628.8L599.9 629.1L599.3 629.2L597.7 629.6L597.5 629.6L598.4 617.3L600.4 617.4L601.4 602.3L598.5 602.1L599.6 583.5L600.4 569.1L595.1 568.7L596.4 550.7L598 528.5L598.2 524.8L603.8 525.1L605.4 485.5L607.3 438.4L607.5 438.4L610.1 438.5L613.5 438.6L615.3 438.7L615.3 438.8L616 438.9L616.6 438.9L617.3 438.9L617.4 438L617.5 438L618.5 438.3L619.3 438.5L620 438.6L620.1 438.6L620.8 438.7L621.7 438.9L621.9 438.9L622.3 438.9L622.6 438.9L623.6 439L626 439.1L630.2 439.2L634.4 439.4L639.4 439.6L642.9 439.7L647.2 439.8L652.9 440L655.9 440.1L658.2 440.1L660.3 440L662.5 439.9L664.7 439.7L666.7 439.5L668.9 439.3L671 438.9L672.8 438.6L672.9 438.6L672.8 440L672.7 440.3L672.6 440.6L672.5 441.8L672.5 442.2L672.4 444.8L672.3 445.7L672.2 449.2L672.1 453.5L671.9 457.7L671.8 461.2L671.7 462L671.7 462.9L671.6 464.6L671.6 466.3L671.6 466.4L671.5 466.8L671.5 467.4L671.5 468.1L671.5 470.1L671.4 470.6L671.4 471.5L671.3 474.9L671.2 478L671.1 479L671.1 479.5L671.2 479.5L671.2 479.6L671 483.5L670.9 487.8L670.7 492.1L670.5 496.4L670.6 496.4L670.4 500.7L670.2 505L670.1 508.4L670.1 508.6L670 508.7L669.7 509.4L669.8 509.6L669.7 513.1L669.7 513.5L669.7 513.9L669.7 515.1L669.7 516.3L669.7 517.2L669.9 518.9L670.1 518.9L670.2 520.2L670 520.2L670 520.4L670.1 521L670.1 521.1L670.2 522.5L670.3 524.6L670.5 526L670.6 527.3L670.6 528.5L670.9 532.4L671 533.7L671.1 534.5L671.2 535.1L671.4 535.9L671.5 536.3L672.1 538L673.1 541L673.2 541.2L673.3 541.3L674.2 543.9L674.2 544L674.4 544.6L675.1 546.6L676 548.9L677.5 553.2L678.7 556.5L679.1 557.6L679.2 558.2L679.4 558.7L679.6 559.6L679.7 560.2L679.7 560.8L679.8 561.3L679.9 561.7L680 562.3L679.9 563.8L679.9 565L679.5 578.4L679.4 578.8L679.3 584.7L679.2 588.6L679.1 589.6L679.1 589.8L679 591L679.1 591.7L679.2 591.9L679.3 592.5L679.3 592.8L679.3 593.3L679.4 593.4L679.4 593.6L679.3 594.5L679.3 594.6L679.4 594.6L679.4 594.7L679.4 595L679.3 595.1L679.3 595.6L679.2 598.9L679.2 599L679.2 599.5L679.2 600.7L679.2 601.2L679 601.2L678.9 607.2L678.8 612.5L678.7 614.5L678.6 616.6L678.6 618.3L678.5 620.1L678.5 620.3L678.5 620.9L678.4 621.4L678.4 622L678.3 622.5L678.3 622.7L678.2 623.2L678.1 623.5L677.7 625.2L677.6 625.6L677.2 626.9L677.1 627L676.9 627.6L676.9 627.7L676.2 629.9L675.3 632.4L675.2 632.6L674.4 634.9L673.6 637.4L673.5 637.5L672.5 640.6L672.4 641.1L671.7 642.9L671.5 643.4L671 643.2L670.7 643.1L670.3 642.9L662.6 639.1L657.5 636.7L649 632.6L648.8 632.5L643.2 629.8L643.1 629.7L642.9 629.7L636.1 626.4L634.2 625.5L632.7 624.7L628.4 622.7L627.8 622.8L627.2 623L623.9 623.7Z",
      "opacity": 0.18,
      "weight": 2
    }
  },
  {
    "id": "hgv-nijstad",
    "naam": "Nijstad",
    "slug": "nijstad",
    "type": "kern",
    "cbsWijkCode": "WK011851",
    "korteOmschrijving": "Landelijk recreatie- en buitengebied ten westen van Hoogeveen met recreatieplas Paviljoen Nijstad.",
    "keywords": [
      "nijstad",
      "paviljoen nijstad",
      "strand nijstad",
      "nijstad hoogeveen"
    ],
    "svgPath": {
      "id": "hgv-nijstad",
      "name": "Nijstad",
      "slug": "nijstad",
      "d": "M96.7 402.6L99.5 402.2L104.8 408L106.5 407.8L115.8 429.4L116.2 430.4L115.7 436.2L115.5 437.8L114.5 451.9L114 459.9L113.7 462.2L113.1 464.2L112.8 465.6L112.5 467.8L112.4 470.2L112 470.2L111.8 470.2L108.5 470.6L105.1 471.1L104.2 471.2L101.3 471.6L98.7 472.2L98.5 472.2L98.4 472.2L98.3 472.3L93.6 474.9L93.5 474.9L93.5 475L92.8 473.9L92.7 473.9L92.2 474.1L89.5 475.1L89 475.3L88.8 475.4L86.1 476.4L85.3 476.8L84.1 477.5L83.8 477.7L83.3 477.9L83.2 477.9L81.6 478.9L80.6 479.5L80 479.8L78.2 480.9L77.9 481.2L76.6 482.2L75.9 483.1L75.7 483.4L75.6 483.5L75.5 483.5L75.2 484L75 484.3L74 485.4L73.4 486L73.1 486.2L72.7 486.6L72 487.1L71.2 487.6L70.2 488.2L68.3 489.5L67.8 490L67.4 490.4L67.2 490.7L67.1 491L68 491.9L68.1 492L68.4 492.8L67.6 492.2L66.3 491.3L65.7 490.8L64.2 489.7L63.3 489L62.3 488.1L62.3 488L59.6 485.4L58.3 484.2L57.8 483.8L56.9 483.1L56.9 483L56.4 482.7L54.6 481.5L54.3 481.3L53 480.5L50.9 479.2L48.3 477.7L47.8 477.5L47.3 477.1L42.3 474.2L39.3 472.4L39.2 472.4L38.3 471.9L36.7 470.9L34.3 469.6L32.8 468.7L32.7 468.6L32.6 468.5L32.3 468.3L31.8 468L31.8 467.9L31.4 467.7L31 467.4L30.4 466.9L30.3 466.8L30.1 467.1L27.6 470.7L25.5 473.8L23.3 476.9L22.5 475.9L22.3 475.7L21.7 475.1L21.6 474.8L21.5 474.7L21.5 474.5L20.9 473.7L20.8 473.5L20.7 473.3L20.5 472.9L20.4 472.6L20.2 472.2L20.2 471.9L20.1 471.8L20.1 471.4L20 471L20 470.6L20 470.2L20 469.9L20.1 469.7L20.1 469.5L20.2 469L20.3 468.6L20.5 468.2L20.7 467.7L21.4 466L21.4 465.9L21.5 465.9L21.6 465.5L21.7 465.2L22 464.7L22.1 464.3L22.3 463.9L22.4 463.6L22.6 463.1L22.7 462.7L22.8 462.2L22.9 461.8L23 461.3L23.1 460.9L23.1 460.4L23.1 459.9L23.1 459.4L23.1 459L23.1 458.5L23.1 458L23.1 457.6L23.1 457.2L23.2 456.9L23.2 456.3L23.3 455.8L23.3 455.3L23.4 454.7L23.5 454.3L23.6 453.8L23.8 453.3L23.9 452.8L24.1 452.3L24.2 451.9L24.4 451.4L24.6 450.9L24.8 450.5L24.9 450L25.1 449.6L25.2 449.2L25.3 448.7L25.3 448.3L25.4 447.8L25.4 447.3L25.5 446.9L25.5 446.4L25.5 445.9L25.4 445.5L25.4 445L25.3 444.2L25.3 443.9L25.2 443.8L25.2 443.4L25.2 442.9L25.2 442.3L25.3 441.6L25.3 441L25.4 440.5L25.6 439.9L25.7 439.3L25.9 438.8L26.1 438.3L26.5 437.4L26.7 437L27 436.4L27.3 436L27.5 435.7L27.8 435.3L28.1 435L28.4 434.7L28.7 434.4L29 434.2L29.3 433.9L29.7 433.7L30.1 433.5L30.3 433.4L30.5 433.3L30.9 433.1L31.1 433L31.5 432.9L31.9 432.8L32.3 432.7L33 432.7L33.6 432.6L33.9 432.5L34.3 432.5L34.9 432.4L35.1 432.3L35.4 432.3L35.9 432.2L36.3 432L36.6 432L36.7 431.9L37.1 431.7L37.6 431.5L38 431.3L38.3 431.1L38.5 431L38.6 430.9L38.8 430.7L38.9 430.7L39.2 430.4L39.6 430.1L40.3 429.5L40.9 429.1L40.9 429L41.1 428.9L41.3 428.7L42.1 428.1L42.8 427.4L42.9 427.3L43.1 427.1L43.4 426.9L43.5 426.7L44.1 426.2L44.6 425.7L45.1 425.1L45.5 424.7L45.9 424.3L46.3 423.7L46.9 423.1L47.3 422.5L47.7 422L48.1 421.5L48.6 420.8L48.8 420.5L49 420.2L49.3 419.8L49.5 419.4L49.7 419.1L50.6 417.7L51.1 417L49.9 407.7L50.2 407.3L50.6 406.8L88 394.3Z",
      "opacity": 0.18,
      "weight": 2
    }
  },
  {
    "id": "hgv-noord",
    "naam": "Noord",
    "slug": "noord",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Noordelijke stadswijk van Hoogeveen rond het station, de Noorderweg en Ziekenhuis Bethesda.",
    "keywords": [
      "hoogeveen noord",
      "wijk noord",
      "noorderweg",
      "bethesda",
      "ziekenhuis bethesda",
      "de vennen",
      "spoorlaan"
    ],
    "svgPath": {
      "id": "hgv-noord",
      "name": "Noord",
      "slug": "noord",
      "d": "M241.9 322.3L245.9 323.8L238.1 327.6L238.7 329.2L233.6 331.6L233.7 331.9L233.7 334.1L233.6 336.8L233.6 347.1L245.4 346.7L251.2 347.4L250.8 356.2L248.7 356.2L248.9 361.6L242.8 361.1L233 360.2L230.3 360.1L215.2 359L210.3 358.6L206.3 358.1L204.4 358L196 358.2L197.8 357.6L199.4 356.9L201.4 355.9L202.4 355.3L204.1 354.1L205.2 353.2L205.4 353.1L207.1 351.7L209.4 349.7L212.2 346.9L217.8 341.1L225 333.6L231.5 327L232.9 325.2L234.2 323.4L234.7 322.5L240.6 319.6Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-noordscheschut",
    "naam": "Noordscheschut",
    "slug": "noordscheschut",
    "type": "dorp",
    "cbsWijkCode": "WK011855",
    "korteOmschrijving": "Levendig kanaaldorp direct ten oosten van Hoogeveen.",
    "keywords": [
      "noordscheschut",
      "zwarte dijkje",
      "coevorderstraatweg",
      "drostenraai",
      "de cichorei",
      "vv noordscheschut"
    ],
    "svgPath": {
      "id": "hgv-noordscheschut",
      "name": "Noordscheschut",
      "slug": "noordscheschut",
      "d": "M375.1 367L381.1 367.4L381.1 367.6L400.3 368.8L401 365.2L401.4 360.2L401.9 355.1L400.7 355.1L394.1 339.8L364.5 340.4L360.9 323.2L360.6 322.4L356.4 302.2L366.6 296.6L370.9 294.3L373.8 292.6L384.3 316.9L386.2 315.5L452.7 324.3L438.2 378.7L447.3 379.2L445.6 405.2L431.6 404.5L430.5 426.5L403.8 425.5L403.1 425.5L376.2 423.9L348.6 422.3L348.6 421.1L348.6 416.7L348.2 413.7L347.9 412.5L347.4 411.4L346.8 410.2L346.3 409.3L345.8 408.5L345.6 408.1L345.4 407.9L345.1 407.6L345 407.5L350.2 399.5L351.9 394.6L353 385.6L353.7 368.4L358.5 368.8L359.1 368.9L374.8 370Z",
      "opacity": 0.18,
      "weight": 2
    }
  },
  {
    "id": "hgv-oost",
    "naam": "Oost",
    "slug": "oost",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Oostelijke stadswijk van Hoogeveen tussen Centrum, Bentinckspark en Krakeel.",
    "keywords": [
      "hoogeveen oost",
      "wijk oost",
      "van echtenstraat",
      "schutstraat",
      "het haagje"
    ],
    "svgPath": {
      "id": "hgv-oost",
      "name": "Oost",
      "slug": "oost",
      "d": "M248.9 361.6L269.4 362.8L270.5 362.9L269.3 396L268.7 398.7L268.6 399.4L268.1 399.4L261.2 398.9L254.9 398.6L253.4 398.7L244.5 400.1L245 393.3L245.3 387.5L246.2 375.2L242.9 375L243.2 370.2L242.6 367.2L242.8 361.1Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-pesse",
    "naam": "Pesse",
    "slug": "pesse",
    "type": "dorp",
    "cbsWijkCode": "WK011860",
    "korteOmschrijving": "Karakteristiek esdorp in het noordwesten van gemeente Hoogeveen nabij het Dwingelderveld.",
    "keywords": [
      "pesse",
      "pesserveld",
      "hoogeveenseweg pesse",
      "oostering",
      "dorpshuis de wenning",
      "a28 pesse"
    ],
    "svgPath": {
      "id": "hgv-pesse",
      "name": "Pesse",
      "slug": "pesse",
      "d": "M257.6 225.8L245.8 279.9L239.8 307.6L239.4 309.5L236.7 308.9L233.4 308.3L230.7 308L228.4 308L226 308.3L219.4 309.7L207.6 312L197.2 313.9L197.1 313.5L196.6 310.8L195.8 307.6L195 304.7L194.7 303.5L194.4 302.7L192.9 298.7L171.9 244.4L171.7 244L167.8 230.9L164.3 238.2L105.1 274.3L101.5 267.7L74.4 284.2L71.9 277.7L71.8 277.5L71 275.3L70.8 274.9L70.8 274.8L69 270.1L69 269.9L68.8 269.5L85.4 254.3L81.1 249.5L65.6 232.5L64.8 232.8L60.3 234.3L59.4 234.6L57.2 235.3L56.2 235.7L56 235.2L55.9 234.9L44.6 205.4L44.6 205.3L44.5 205.1L44.5 205L41 195.7L39.3 191.2L38.9 190.1L39.9 189.6L41.1 189L42.3 188.5L43.5 187.9L44.7 187.4L46 186.8L47.2 186.3L48.5 185.8L49.2 185.6L50 185.3L49.9 185L49.7 184.5L53.5 183.9L56.2 183.2L58.4 182.5L60.9 181.9L63.6 181.2L66.6 180.6L71.3 179.7L76 178.7L76.2 178.7L80.4 177.8L80.9 177.7L83 177.3L83.8 177L84.8 176.7L87.6 176.2L89.1 176L91.4 175.5L91.4 175.4L92.5 175.1L94.5 174.5L96.5 173.9L98.6 173.1L100.5 172.3L102.4 171.4L104.4 170.5L106.2 169.5L108.1 168.5L109.8 167.4L111.4 166.3L111.7 166.1L111.8 166L113.1 165.1L114.8 163.8L116.4 162.5L117.9 161.2L119.4 159.8L120.9 158.3L122.3 156.8L125 153.7L126.7 151.9L126.7 151.8L127 151.5L128.8 149.6L128.9 149.4L129.6 148.7L130.1 148L130.5 147.6L130.9 147.2L132.1 145.9L132.4 145.5L132.9 145L133.6 144.3L133.8 144.1L133.9 144.1L135.3 142.8L135.9 141.9L135.9 142L137.4 141.4L137.5 141.4L137.7 141.3L138 141.1L138.3 140.9L138.6 140.7L138.8 140.5L138.9 140.4L139 140.4L139.1 140.2L139.2 140.1L139.3 140L139.4 139.9L139.6 139.7L140 139L140.1 138.8L140.3 138.6L140.5 138.1L140.7 137.7L141.4 136L142.6 136.4L142.7 136.7L142.9 136.1L143.2 134.2L143.3 134L143.3 133.6L144.1 133.6L144.2 133.1L143.6 133.2L143.6 133.1L143.8 132.1L143.8 131.4L143.8 131.2L143.9 130.3L143.9 130.2L143.9 129.8L143.3 129.8L143.1 129.2L142.9 128.9L143.2 128.5L143.2 128.4L143.3 128.2L143.4 122.5L143.5 118.7L143.7 110.7L143.7 110.2L143.7 108.5L144.1 108.2L144.1 105.7L144.1 103L144.2 100.7L144.2 100.2L144.3 97.5L144.1 95L144.3 94.7L144.3 94.6L144.4 94.3L144.6 93L144.6 92.9L144.9 90.1L145 90L145 89.4L145 89.3L145.4 86.7L145.8 84.1L146.2 81.6L146.3 81.3L146.9 78L147 77.6L147 77.5L147.7 74.7L148.4 71.8L148.5 71.4L149.2 69L149.2 68.9L149.5 67.9L150.1 66L151.1 63L151.5 62L152.1 60.1L153.1 57.2L155.6 51.4L156.2 50.2L156.9 48.6L157.3 47.8L157.5 47.3L161.7 37.8L163.3 34.3L167.9 24L168.9 21.7L169.6 20L172.3 20.9L173.3 21.3L187 25.9L189.6 26.8L194 28.2L194 28.3L194.1 28.3L194.2 28.3L194.6 28.5L194.8 28.5L195 28.6L197.1 29.3L199 30L207.6 32.8L211.5 34.2L225.6 38.9L226.3 39.2L226.5 39.2L226.6 39.3L235.4 42.3L235.5 42.3L235.7 42.4L235.8 42.4L235.9 42.4L236 42.5L236.3 42.6L240.6 44L242 44.5L243.1 44.9L244.2 45.2L245.2 45.6L246.3 45.9L247.3 46.3L248.5 46.7L250.4 47.3L254.1 48.6L256.4 49.3L258.3 50L268 53.3L274.4 55.5L276.3 60.3L277.7 64L280.3 71L281.6 74.1L281.7 74.4L281.7 74.5L281.9 75L282.4 76.4L283.6 79.4L283.7 79.8L285.8 85.2L286.8 87.9L287 88.4L286.3 91.6L282.6 108.6L280.7 116.8L280.9 116.8L280.3 119.7L279.3 123.9L279.3 124L277.8 131L277.9 131.1L277.2 134.3L276.9 134.3L276.1 137.4L274.5 145L273.8 148.4L273.7 148.7L273.1 151.6L273.3 151.6L273.2 152.2L272.9 153.8L272.8 153.9L272.5 155.4L272.2 156.9L271.7 158.9L271.3 160.9L271.2 161.2L271.2 161.5L271.1 161.5L271.3 161.5L271.7 161.5L258.3 222.9Z",
      "opacity": 0.18,
      "weight": 2
    }
  },
  {
    "id": "hgv-schoonvelde",
    "naam": "Schoonvelde",
    "slug": "schoonvelde",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Groene gezinswijk aan de westzijde van Hoogeveen met winkelcentrum De Weide.",
    "keywords": [
      "schoonvelde",
      "schoonvelde oost",
      "schoonvelde west",
      "winkelcentrum de weide",
      "de akkers",
      "de weide"
    ],
    "svgPath": {
      "id": "hgv-schoonvelde",
      "name": "Schoonvelde",
      "slug": "schoonvelde",
      "d": "M164.5 413.2L163.7 413.3L162.4 406.3L161.6 403.5L161.6 400L161.6 399.6L160.5 395.9L160.5 392.6L159.9 390.4L159.6 388.9L159.6 384.5L160.5 384.5L161.7 384.5L162.2 384.4L162.7 384.3L163.4 384L172.8 378.5L173.5 378.2L174.1 377.9L174.4 377.8L175.2 377.6L176.1 377.5L177 377.4L177.7 377.4L186.7 377.2L195 377.1L195.2 382.4L195.4 386.6L195.5 388.7L196.2 408L185.7 409.8L179 410.9Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-schutlanden",
    "naam": "Schutlanden",
    "slug": "schutlanden",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Ruime woonwijk in het zuidwesten van Hoogeveen (Schutlanden-Oost en West).",
    "keywords": [
      "schutlanden",
      "schutlanden oost",
      "schutlanden west",
      "de weide",
      "weidebloemen"
    ],
    "svgPath": {
      "id": "hgv-schutlanden",
      "name": "Schutlanden",
      "slug": "schutlanden",
      "d": "M167.4 440.9L148.5 439.2L148.9 415.6L156.4 414.5L163.7 413.3L164.5 413.2L179 410.9L185.7 409.8L196.2 408L196.2 408.3L196.3 413.4L196.1 418.4L196 420.1L195.6 422.8L194.8 426.4L194.1 428.8L193.1 431.8L192.4 433.5L191.4 435.7L187.7 443L168.1 440.9L167.8 440.9Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-steenbergerweiden",
    "naam": "Steenbergerweiden",
    "slug": "steenbergerweiden",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Groene woonbuurt in Hoogeveen-West rond het Steenbergerpark.",
    "keywords": [
      "steenbergerweiden",
      "steenbergerpark",
      "steenbergerweg",
      "de weide"
    ],
    "svgPath": {
      "id": "hgv-steenbergerweiden",
      "name": "Steenbergerweiden",
      "slug": "steenbergerweiden",
      "d": "M159.6 388.9L159.9 390.4L160.5 392.6L160.5 395.9L161.6 399.6L161.6 400L161.6 403.5L162.4 406.3L163.7 413.3L156.4 414.5L148.9 415.6L146.6 415.9L145.2 416.5L136.5 391.8L138.9 392L141.3 390.9L149.6 388.2L150.5 387.7L151.8 386.7L153.9 385.1L154.5 384.8L155 384.6L155.7 384.5L156.6 384.5L159.6 384.5Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-stuifzand",
    "naam": "Stuifzand",
    "slug": "stuifzand",
    "type": "dorp",
    "cbsWijkCode": "WK011859",
    "korteOmschrijving": "Landelijk dorp in het noorden van Hoogeveen met bos- en agrarisch gebied.",
    "keywords": [
      "stuifzand",
      "zwartschaap",
      "hoofdstraat stuifzand",
      "sebbing",
      "de boerhoorn"
    ],
    "svgPath": {
      "id": "hgv-stuifzand",
      "name": "Stuifzand",
      "slug": "stuifzand",
      "d": "M277.3 161.2L277.5 161.2L277.7 161.2L278 161.2L278.3 161.3L278.4 161.3L279.4 161.5L279.5 161.6L279.7 161.6L279.8 161.6L281 161.9L282.1 162.2L282.6 162.3L282.7 162.3L284.2 162.7L287.4 163.5L289.7 164.1L289.8 164.1L290 164.2L290.1 164.2L290.7 164.4L292.5 164.9L292.7 164.9L292.9 165L293.8 165.2L296.2 165.8L297.4 166.1L297.5 166.1L297.7 166.2L298.6 166.4L299.5 166.6L299.7 166.7L300.2 166.8L301.6 167.2L302.5 167.4L302.8 167.5L303.2 167.6L304.9 168L306.3 168.3L307.1 168.6L307.4 168.6L307.5 168.7L307.6 168.7L307.7 168.8L307.8 168.8L307.9 168.9L307.9 169.5L308.3 169.9L308.4 169.9L310.3 171.8L310.4 171.9L310.5 172L310.7 172.1L311 172.4L313.6 174.9L313.7 175.2L314 174.9L316 173L316.1 172.9L316.2 172.8L316.2 172.7L316.8 172.2L317 172L317.3 171.7L317.5 171.6L318.3 171.1L318.9 170.7L319.1 170.6L320 170L320.1 170.1L320.3 170.3L320.6 170.7L320.7 170.9L320.9 171.2L321.6 172.9L322.1 174L322.7 175.6L323.2 176.7L323.3 176.8L323.4 177L323.5 177.4L323.6 177.5L323.7 178L324.2 179.1L324.6 180L324.7 180.2L324.9 180.5L325.3 181.6L325.5 182L325.8 182.8L326.1 183.3L326.1 183.4L326.3 183.8L326.7 184.7L326.9 185.3L327 185.6L328 187.8L329 190.1L329.7 191.7L330.3 193.2L330.7 194.1L330.9 194.5L331 194.8L331.4 195.7L331.6 196.1L331.8 196.6L332 196.9L332.1 197.3L332.4 198L332.5 198.3L332.6 198.5L333 199.4L333.4 200.4L334.1 201.9L334.6 203L334.6 203.2L334.8 203.5L335 203.4L353.8 247.1L374 292.5L373.8 292.6L370.9 294.3L366.6 296.6L356.4 302.2L334.4 314.3L315.6 324.5L312.7 326.3L306.8 329.4L306.5 328.8L302.7 323.5L302 322.5L301 321.6L300.4 321L299 320.2L297.6 319.6L296.4 319.2L295.5 319L294.1 318.9L269.5 316.3L266.6 315.9L264.9 315.6L255.8 313.4L240.4 309.8L239.4 309.5L239.8 307.6L245.8 279.9L257.6 225.8L258.3 222.9L271.7 161.5L272.1 161.5L272.5 161.5L272.7 161.5L272.9 161.5L275.1 161.3L276 161.2L276.4 161.2L276.5 161.2L276.6 161.1L276.8 161.1L276.9 161.1L277 161.1L277.1 161.1Z",
      "opacity": 0.18,
      "weight": 2
    }
  },
  {
    "id": "hgv-tiendeveen",
    "naam": "Tiendeveen",
    "slug": "tiendeveen",
    "type": "dorp",
    "cbsWijkCode": "WK011858",
    "korteOmschrijving": "Veenkoloniaal lintdorp in het noordoosten van de gemeente Hoogeveen.",
    "keywords": [
      "tiendeveen",
      "molenweg tiendeveen",
      "kerkweg tiendeveen",
      "drijberseweg",
      "de eiken"
    ],
    "svgPath": {
      "id": "hgv-tiendeveen",
      "name": "Tiendeveen",
      "slug": "tiendeveen",
      "d": "M411.7 188.3L417.8 188.2L421.6 188.1L423 188.1L423.1 188.1L426.9 188L428.1 188L428.2 188L429.2 188L434.5 187.9L435.1 187.9L442.5 187.7L445.7 187.7L446.3 187.6L447.3 187.6L447.6 187.6L448.2 187.6L450.4 187.5L456.4 187.4L461.1 187.3L467.6 187.2L468.2 187.2L473.8 187L480.9 186.9L481 186.9L481 187L481.2 187L481.4 187.1L485.4 186.9L489.2 186.8L489.4 186.8L489.5 186.8L486.8 196.9L484.5 205.2L484.3 205.8L484.3 205.9L482.1 213.6L480.3 221.1L479.5 223.9L478.1 229.2L477.8 230.2L476.5 235.5L475.5 239.1L474 244.6L473.8 245.3L472.2 251.4L470.5 257.7L470.4 257.8L468.9 263.7L468.7 264.1L467.2 269.9L466.4 272.9L465.2 277.3L464.1 281.6L464 281.7L463.6 283.1L464.1 283.2L458.4 306.1L457.9 308.4L457.4 309.7L456.8 311L456 312.1L456 312.2L452.7 324.3L386.2 315.5L384.3 316.9L373.8 292.6L374 292.5L353.8 247.1L335 203.4L335.2 203.3L335.3 203.2L337.1 202.5L339.2 201.5L341.4 200.6L346.9 198.2L351.3 196.3L354.5 194.9L354.8 194.8L354.9 194.7L355.9 194.3L356.2 194.1L356.5 194L357.7 193.5L361 192L361.2 192L362.7 191.3L363.8 190.8L366.8 189.5L367.5 189.2L368.9 188.6L370.3 188L370.5 187.9L371.9 187.3L372.9 186.9L374.2 186.3L375.8 185.6L378 184.6L378.8 184.3L379.5 184L379.7 183.9L379.9 183.8L380.3 183.6L381.1 183.4L386.7 180.9L390.6 179.1L400.1 174.8L406.3 188.5Z",
      "opacity": 0.18,
      "weight": 2
    }
  },
  {
    "id": "hgv-trasselt",
    "naam": "Trasselt",
    "slug": "trasselt",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Moderne woonbuurt in het zuidwesten van Hoogeveen nabij De Weide en Erflanden.",
    "keywords": [
      "trasselt",
      "de weide",
      "trasselt hoogeveen"
    ],
    "svgPath": {
      "id": "hgv-trasselt",
      "name": "Trasselt",
      "slug": "trasselt",
      "d": "M136.5 391.8L145.2 416.5L115.8 429.4L106.5 407.8L107.9 405.8L117 399.2L118.2 403.5L119.7 402.3L121.1 400.3L125.4 397L127.5 396.3L131.7 393.2L135.4 391.7Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-venesluis",
    "naam": "Venesluis",
    "slug": "venesluis",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Karakteristieke wijk ten noorden van het centrum langs de historische waterverbindingen.",
    "keywords": [
      "venesluis",
      "alteveerstraat",
      "kanaalweg",
      "het haagje",
      "stroomdal",
      "hoogeveen venesluis"
    ],
    "svgPath": {
      "id": "hgv-venesluis",
      "name": "Venesluis",
      "slug": "venesluis",
      "d": "M231.3 433.9L231 438.2L230.5 439.8L229.9 447.5L187.7 443L191.4 435.7L192.4 433.5L193.1 431.8L194.1 428.8L194.8 426.4L195.6 422.8L196 420.1L196.1 418.4L196.3 413.4L196.2 408.3L196.2 408L206.6 406.3L219.7 404.1L227.3 403.2L233.9 401.8Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-west",
    "naam": "West",
    "slug": "west",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Westelijke stadswijk van Hoogeveen met winkelcentrum De Nije Nering en woonbuurten langs de A28.",
    "keywords": [
      "hoogeveen west",
      "wijk west",
      "de nije nering",
      "nije nering",
      "beukemaplein",
      "zuiderweg",
      "altena"
    ],
    "svgPath": {
      "id": "hgv-west",
      "name": "West",
      "slug": "west",
      "d": "M206.3 358.1L210.3 358.6L215.2 359L230.3 360.1L230.2 364.9L229 364.9L229 369.2L229.5 369.2L229.5 370.7L230.2 370.7L230.3 377.6L230.6 384L229.6 384.1L229.6 385.2L230.2 385.2L230.5 392.8L231 398.3L228.2 398.8L227.6 399.6L224.1 400.1L223.1 401.5L219.6 401.7L219.7 404.1L206.6 406.3L196.2 408L195.5 388.7L195.4 386.6L195.2 382.4L195 377.1L195 376L195 373.9L195 371.8L195.2 367.9L196 358.2L204.4 358Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-wolfsbos",
    "naam": "Wolfsbos",
    "slug": "wolfsbos",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Grote groene woonwijk in het zuidoosten van de stad Hoogeveen met scholen, parken en winkelcentrum.",
    "keywords": [
      "wolfsbos",
      "valkenlaan",
      "buizerdlaan",
      "sperwerlaan",
      "de bonte",
      "winkelcentrum wolfsbos"
    ],
    "svgPath": {
      "id": "hgv-wolfsbos",
      "name": "Wolfsbos",
      "slug": "wolfsbos",
      "d": "M272.2 399.8L277 400.2L279.6 400.4L282.4 400.6L288.9 400.7L304.8 400.9L305.6 400.9L319.5 401.1L332.2 401.3L333.2 401.3L334.5 401.5L335.9 401.8L337.1 402.1L338.2 402.5L339.3 403L340.2 403.5L340.8 403.9L341.7 404.4L342.5 405L343.3 405.7L344.2 406.5L344.5 406.9L344.8 407.2L345 407.5L344.7 407.9L326.1 420.3L298.4 438.1L292.2 441.8L285.5 432.4L285.6 432.3L285.9 432.2L286 432.2L286.2 432.1L286.4 432L286.7 431.8L287.4 431.3L269.1 406.1L268.7 405.5L268.4 404.9L268.3 404.2L268.2 403.2L268.5 400L268.6 399.4Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-zuid",
    "naam": "Zuid",
    "slug": "zuid",
    "type": "wijk",
    "cbsWijkCode": "WK011850",
    "korteOmschrijving": "Zuidelijke stadswijk van Hoogeveen tussen Centrum, Wolfsbos en de A37.",
    "keywords": [
      "hoogeveen zuid",
      "wijk zuid",
      "de klencke",
      "park doornen",
      "alteveerstraat zuid",
      "zuidwoldigerweg"
    ],
    "svgPath": {
      "id": "hgv-zuid",
      "name": "Zuid",
      "slug": "zuid",
      "d": "M261.2 398.9L268.1 399.4L268.6 399.4L268.5 400L268.2 403.2L268.3 404.2L268.4 404.9L268.7 405.5L269.1 406.1L287.4 431.3L286.7 431.8L286.4 432L286.2 432.1L286 432.2L285.9 432.2L285.6 432.3L285.5 432.4L292.2 441.8L289.5 443.3L288.3 443.8L285.9 444.8L282.6 446.1L277.3 447.7L270 448.9L265 449.4L258.2 449.9L254.5 449.9L250.2 449.7L229.9 447.5L230.5 439.8L231 438.2L231.3 433.9L233.9 401.8L236.9 401.3L239.5 400.8L244.4 400.1L244.5 400.1L253.4 398.7L254.9 398.6Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  },
  {
    "id": "hgv-zuideropgaande-nieuw-moscou",
    "naam": "Zuideropgaande Nieuw Moscou",
    "slug": "zuideropgaande-nieuw-moscou",
    "type": "kern",
    "cbsWijkCode": "WK011861",
    "korteOmschrijving": "Landelijke kernen Zuideropgaande en Nieuw Moscou in het uiterste zuiden van gemeente Hoogeveen.",
    "keywords": [
      "zuideropgaande",
      "nieuw moscou",
      "moscou",
      "slood",
      "hollandscheveld zuid",
      "zuideropgaande nieuw moscou"
    ],
    "svgPath": {
      "id": "hgv-zuideropgaande-nieuw-moscou",
      "name": "Zuideropgaande Nieuw Moscou",
      "slug": "zuideropgaande-nieuw-moscou",
      "d": "M410.4 516.2L416.3 516.6L413.2 571.4L407.7 668.9L435.8 670.6L434.9 671.1L434.9 671.2L432.2 672.6L432.1 672.7L430.6 673.9L430.2 674.3L427.8 676.4L427.7 676.5L424.8 679L424.1 679.6L422.9 680.6L421.7 681.7L421.6 681.8L418.5 684.5L416.7 686.1L414.9 687.6L414.7 687.8L414.6 687.9L412.8 689.4L412.8 689.5L410.9 691.1L410.8 691.2L409.3 692.5L405.4 695.9L403.5 697.5L401.9 698.9L401.6 699.1L401.6 699.2L400.7 699.9L397.8 702.4L397.1 703.1L394.2 705.7L394.1 705.7L390.7 708.7L386.9 712L386.8 712.1L386.1 712.7L383.6 714.9L383.6 715L382.9 715.5L382.8 715.6L383.8 691.3L384.6 673.4L384.8 668.1L384.8 667.9L384.8 667.5L392.1 668L399.5 527.1L393.4 526.7L393.8 520L400.7 520.5L400.9 515.6Z",
      "opacity": 0.18,
      "weight": 1.5
    }
  }
];

export const HOOGEVEEN_MAP_PATHS: BuurtPath[] = HOOGEVEEN_WIJKEN_PRESET.map((item) => item.svgPath);
