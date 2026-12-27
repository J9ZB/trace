import { rtl } from "./i18n";

/** The 80 things the object model knows, in Arabic. The server keeps the English names. */
const ARABIC: Record<string, string> = {
  "person": "شخص", "bicycle": "دراجة هوائية", "car": "سيارة", "motorcycle": "دراجة نارية", "airplane": "طائرة", "bus": "حافلة", "train": "قطار",
  "truck": "شاحنة", "boat": "قارب", "traffic light": "إشارة مرور", "fire hydrant": "صنبور إطفاء", "stop sign": "علامة قف", "parking meter": "عداد موقف",
  "bench": "مقعد طويل", "bird": "طائر", "cat": "قطة", "dog": "كلب", "horse": "حصان", "sheep": "خروف", "cow": "بقرة", "elephant": "فيل", "bear": "دب",
  "zebra": "حمار وحشي", "giraffe": "زرافة", "backpack": "حقيبة ظهر", "umbrella": "مظلة", "handbag": "حقيبة يد", "tie": "ربطة عنق", "suitcase": "حقيبة سفر",
  "frisbee": "قرص طائر", "skis": "زلاجات", "snowboard": "لوح تزلج على الثلج", "sports ball": "كرة", "kite": "طائرة ورقية", "baseball bat": "مضرب بيسبول",
  "baseball glove": "قفاز بيسبول", "skateboard": "لوح تزلج", "surfboard": "لوح ركوب الأمواج", "tennis racket": "مضرب تنس", "bottle": "زجاجة",
  "wine glass": "كأس", "cup": "كوب", "fork": "شوكة", "knife": "سكين", "spoon": "ملعقة", "bowl": "وعاء", "banana": "موزة", "apple": "تفاحة",
  "sandwich": "شطيرة", "orange": "برتقالة", "broccoli": "بروكلي", "carrot": "جزرة", "hot dog": "نقانق", "pizza": "بيتزا", "donut": "دونات", "cake": "كعكة",
  "chair": "كرسي", "couch": "أريكة", "potted plant": "نبتة في أصيص", "bed": "سرير", "dining table": "طاولة طعام", "toilet": "مرحاض", "tv": "تلفاز",
  "laptop": "حاسوب محمول", "mouse": "فأرة حاسوب", "remote": "جهاز تحكم", "keyboard": "لوحة مفاتيح", "cell phone": "هاتف محمول", "microwave": "ميكروويف",
  "oven": "فرن", "toaster": "محمصة خبز", "sink": "حوض", "refrigerator": "ثلاجة", "book": "كتاب", "clock": "ساعة", "vase": "مزهرية", "scissors": "مقص",
  "teddy bear": "دمية دب", "hair drier": "مجفف شعر", "toothbrush": "فرشاة أسنان",
};

export const objectName = (label: string) => (rtl && ARABIC[label]) || label;
