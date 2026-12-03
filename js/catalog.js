// 檢查項目目錄：依「至尊套餐」項目整理。
// 參考值為一般成人常用範圍，僅供視覺化參考；若匯入資料自帶 ref（醫院報告上的參考值），會優先使用醫院的參考值。
//
// 欄位說明
//   id       內部代碼（匯入 JSON / CSV 時使用）
//   name     中文名稱
//   aliases  PDF / 文字解析時用來比對的關鍵字
//   unit     單位
//   organs   對應到 3D 人體上的器官 id（見 ORGANS）
//   ref      { low, high } 或依性別 { M:{low,high}, F:{low,high} }
//   tiers    分級門檻：由小到大 [{ below: 數值, status }]，最後一項可省略 below 代表其餘
//   qual     定性項目：{ good: [...], bad: [...] }，值比對後決定狀態
//   sex      'M' 或 'F'：只適用於該性別

export const STATUS = {
  normal: { label: '正常', color: '#21f3c3', rank: 0 },
  watch: { label: '注意', color: '#ffc845', rank: 1 },
  abnormal: { label: '異常', color: '#ff4d6d', rank: 2 },
  unknown: { label: '未檢', color: '#5c7a99', rank: -1 },
};

export const ORGANS = {
  body: { name: '全身 / 體位', system: '一般' },
  eyes: { name: '眼睛', system: '感官' },
  brain: { name: '腦部', system: '神經' },
  headVessels: { name: '頭頸動脈', system: '心血管' },
  thyroid: { name: '甲狀腺', system: '內分泌' },
  lungs: { name: '肺臟', system: '呼吸' },
  heart: { name: '心臟', system: '心血管' },
  coronary: { name: '冠狀動脈', system: '心血管' },
  vessels: { name: '血管 / 代謝', system: '心血管' },
  blood: { name: '血液 / 骨髓', system: '血液' },
  liver: { name: '肝臟', system: '消化' },
  gallbladder: { name: '膽囊 / 膽道', system: '消化' },
  pancreas: { name: '胰臟', system: '消化' },
  spleen: { name: '脾臟', system: '免疫' },
  stomach: { name: '食道 / 胃 / 十二指腸', system: '消化' },
  colon: { name: '大腸 / 直腸', system: '消化' },
  kidneys: { name: '腎臟', system: '泌尿' },
  bladder: { name: '膀胱 / 尿路', system: '泌尿' },
  prostate: { name: '攝護腺 / 睪丸', system: '生殖', sex: 'M' },
  breast: { name: '乳房', system: '生殖', sex: 'F' },
  uterus: { name: '子宮 / 卵巢', system: '生殖', sex: 'F' },
  spine: { name: '脊椎', system: '骨骼' },
  bones: { name: '骨骼 / 骨密度', system: '骨骼' },
  nasopharynx: { name: '鼻咽', system: '呼吸' },
};

export const CATEGORIES = [
  '一般檢查', '尿液檢查', '血液常規', '肝膽功能', '胰臟功能', '腎功能', '電解質', '痛風', '血糖',
  '血脂', '心血管風險', '甲狀腺', '腫瘤標記', '攝護腺', '肝炎', '維生素', '影像數值',
];

const NEG = { good: ['陰性', 'negative', 'neg', '-', '(-)', 'non-reactive', '無反應', '正常', 'normal', 'nil', '0'], bad: ['陽性', 'positive', 'pos', '+', '(+)', 'reactive', '有反應', '1+', '2+', '3+', '4+', '+-', '±', 'trace'] };

export const TESTS = [
  // ── 一般檢查 ──
  { id: 'height', cat: '一般檢查', name: '身高', aliases: ['身高', 'Height'], unit: 'cm', organs: ['body'], info: true },
  { id: 'weight', cat: '一般檢查', name: '體重', aliases: ['體重', 'Weight'], unit: 'kg', organs: ['body'], info: true },
  { id: 'bmi', cat: '一般檢查', name: 'BMI', aliases: ['BMI', '身體質量指數'], unit: 'kg/m²', organs: ['body'], ref: { low: 18.5, high: 24 },
    tiers: [{ below: 18.5, status: 'watch' }, { below: 24, status: 'normal' }, { below: 27, status: 'watch' }, { status: 'abnormal' }] },
  { id: 'bodyFat', cat: '一般檢查', name: '體脂率', aliases: ['體脂率', '體脂肪率', 'Body Fat'], unit: '%', organs: ['body'], ref: { M: { low: 10, high: 25 }, F: { low: 18, high: 30 } } },
  { id: 'waist', cat: '一般檢查', name: '腰圍', aliases: ['腰圍', 'Waist'], unit: 'cm', organs: ['body'], ref: { M: { low: 0, high: 90 }, F: { low: 0, high: 80 } } },
  { id: 'sbp', cat: '一般檢查', name: '收縮壓', aliases: ['收縮壓', 'SBP', 'Systolic'], unit: 'mmHg', organs: ['heart', 'vessels'], ref: { low: 90, high: 120 },
    tiers: [{ below: 90, status: 'watch' }, { below: 120, status: 'normal' }, { below: 140, status: 'watch' }, { status: 'abnormal' }] },
  { id: 'dbp', cat: '一般檢查', name: '舒張壓', aliases: ['舒張壓', 'DBP', 'Diastolic'], unit: 'mmHg', organs: ['heart', 'vessels'], ref: { low: 60, high: 80 },
    tiers: [{ below: 60, status: 'watch' }, { below: 80, status: 'normal' }, { below: 90, status: 'watch' }, { status: 'abnormal' }] },
  { id: 'pulse', cat: '一般檢查', name: '脈搏', aliases: ['脈搏', 'Pulse', '心跳'], unit: '次/分', organs: ['heart'], ref: { low: 60, high: 100 } },
  { id: 'iopR', cat: '一般檢查', name: '眼壓（右）', aliases: ['右眼眼壓', '眼壓(右)', '眼壓 右', 'IOP OD'], unit: 'mmHg', organs: ['eyes'], ref: { low: 10, high: 21 } },
  { id: 'iopL', cat: '一般檢查', name: '眼壓（左）', aliases: ['左眼眼壓', '眼壓(左)', '眼壓 左', 'IOP OS'], unit: 'mmHg', organs: ['eyes'], ref: { low: 10, high: 21 } },
  { id: 'visionR', cat: '一般檢查', name: '視力（右）', aliases: ['右眼視力', '視力(右)', '視力 右'], unit: '', organs: ['eyes'], ref: { low: 0.8, high: 2.0 } },
  { id: 'visionL', cat: '一般檢查', name: '視力（左）', aliases: ['左眼視力', '視力(左)', '視力 左'], unit: '', organs: ['eyes'], ref: { low: 0.8, high: 2.0 } },

  // ── 尿液 ──
  { id: 'uPH', cat: '尿液檢查', name: '尿液酸鹼值', aliases: ['尿液酸鹼值', '酸鹼值', 'pH'], unit: '', organs: ['kidneys', 'bladder'], ref: { low: 5.0, high: 8.0 } },
  { id: 'uProtein', cat: '尿液檢查', name: '尿蛋白', aliases: ['尿蛋白', 'Protein'], unit: '', organs: ['kidneys'], qual: NEG },
  { id: 'uGlucose', cat: '尿液檢查', name: '尿糖', aliases: ['尿糖', 'Glucose(U)'], unit: '', organs: ['kidneys', 'vessels'], qual: NEG },
  { id: 'uOB', cat: '尿液檢查', name: '尿潛血', aliases: ['潛血', 'Occult Blood', 'OB'], unit: '', organs: ['kidneys', 'bladder'], qual: NEG },
  { id: 'uBil', cat: '尿液檢查', name: '尿膽紅素', aliases: ['尿膽紅素', 'Bilirubin(U)'], unit: '', organs: ['liver'], qual: NEG },
  { id: 'uKetone', cat: '尿液檢查', name: '酮體', aliases: ['酮體', 'Ketone'], unit: '', organs: ['kidneys'], qual: NEG },
  { id: 'uUBG', cat: '尿液檢查', name: '尿膽素原', aliases: ['尿膽素原', 'Urobilinogen', 'UBG'], unit: 'mg/dL', organs: ['liver'], ref: { low: 0.1, high: 1.0 } },
  { id: 'uEpi', cat: '尿液檢查', name: '上皮細胞', aliases: ['上皮細胞', 'Epithelial'], unit: '/HPF', organs: ['bladder'], ref: { low: 0, high: 5 } },
  { id: 'uRBC', cat: '尿液檢查', name: '尿沉渣 紅血球', aliases: ['尿沉渣紅血球', 'RBC(U)', '沉渣 RBC'], unit: '/HPF', organs: ['kidneys', 'bladder'], ref: { low: 0, high: 2 } },
  { id: 'uWBC', cat: '尿液檢查', name: '尿沉渣 白血球', aliases: ['尿沉渣白血球', 'WBC(U)', '沉渣 WBC'], unit: '/HPF', organs: ['bladder'], ref: { low: 0, high: 5 } },

  // ── 血液常規 ──
  { id: 'wbc', cat: '血液常規', name: '白血球', aliases: ['白血球', 'WBC'], unit: '10³/µL', organs: ['blood'], ref: { low: 3.9, high: 10.6 } },
  { id: 'rbc', cat: '血液常規', name: '紅血球', aliases: ['紅血球', 'RBC'], unit: '10⁶/µL', organs: ['blood'], ref: { M: { low: 4.5, high: 5.9 }, F: { low: 4.0, high: 5.2 } } },
  { id: 'hb', cat: '血液常規', name: '血紅素', aliases: ['血紅素', 'Hb', 'Hemoglobin', 'HGB'], unit: 'g/dL', organs: ['blood'], ref: { M: { low: 13.5, high: 17.5 }, F: { low: 12.0, high: 16.0 } } },
  { id: 'hct', cat: '血液常規', name: '血球比容積', aliases: ['血球比容積', 'Hct', 'Hematocrit'], unit: '%', organs: ['blood'], ref: { M: { low: 41, high: 53 }, F: { low: 36, high: 46 } } },
  { id: 'mcv', cat: '血液常規', name: '平均血球體積', aliases: ['平均血球體積', 'MCV'], unit: 'fL', organs: ['blood'], ref: { low: 80, high: 100 } },
  { id: 'mch', cat: '血液常規', name: '平均血球血紅素', aliases: ['平均血球血紅素', 'MCH'], unit: 'pg', organs: ['blood'], ref: { low: 26, high: 34 } },
  { id: 'mchc', cat: '血液常規', name: '平均血色素比容積', aliases: ['平均血色素比容積', '平均血球血紅素濃度', 'MCHC'], unit: 'g/dL', organs: ['blood'], ref: { low: 31, high: 37 } },
  { id: 'plt', cat: '血液常規', name: '血小板', aliases: ['血小板', 'PLT', 'Platelet'], unit: '10³/µL', organs: ['blood', 'spleen'], ref: { low: 150, high: 400 } },
  { id: 'neut', cat: '血液常規', name: '嗜中性球', aliases: ['嗜中性球', 'Neutrophil', 'Seg'], unit: '%', organs: ['blood'], ref: { low: 40, high: 75 } },
  { id: 'lymph', cat: '血液常規', name: '淋巴球', aliases: ['淋巴球', 'Lymphocyte', 'Lym'], unit: '%', organs: ['blood', 'spleen'], ref: { low: 20, high: 45 } },
  { id: 'mono', cat: '血液常規', name: '單核球', aliases: ['單核球', 'Monocyte', 'Mono'], unit: '%', organs: ['blood'], ref: { low: 2, high: 10 } },
  { id: 'eos', cat: '血液常規', name: '嗜酸性球', aliases: ['嗜酸性球', 'Eosinophil', 'Eos'], unit: '%', organs: ['blood'], ref: { low: 0, high: 6 } },
  { id: 'baso', cat: '血液常規', name: '嗜鹼性球', aliases: ['嗜鹼性球', 'Basophil', 'Baso'], unit: '%', organs: ['blood'], ref: { low: 0, high: 2 } },

  // ── 肝膽 ──
  { id: 'tp', cat: '肝膽功能', name: '總蛋白', aliases: ['總蛋白', 'Total Protein', 'T-Protein', 'TP'], unit: 'g/dL', organs: ['liver'], ref: { low: 6.0, high: 8.3 } },
  { id: 'alb', cat: '肝膽功能', name: '白蛋白', aliases: ['白蛋白', 'Albumin', 'ALB'], unit: 'g/dL', organs: ['liver', 'kidneys'], ref: { low: 3.5, high: 5.2 } },
  { id: 'glob', cat: '肝膽功能', name: '球蛋白', aliases: ['球蛋白', 'Globulin'], unit: 'g/dL', organs: ['liver'], ref: { low: 2.0, high: 3.5 } },
  { id: 'agRatio', cat: '肝膽功能', name: '白蛋白/球蛋白比', aliases: ['白蛋白及球蛋白比值', 'A/G', 'A/G Ratio'], unit: '', organs: ['liver'], ref: { low: 1.1, high: 2.5 } },
  { id: 'got', cat: '肝膽功能', name: 'GOT (AST)', aliases: ['GOT', 'AST', 'SGOT'], unit: 'U/L', organs: ['liver', 'heart'], ref: { low: 0, high: 34 } },
  { id: 'gpt', cat: '肝膽功能', name: 'GPT (ALT)', aliases: ['GPT', 'ALT', 'SGPT'], unit: 'U/L', organs: ['liver'], ref: { M: { low: 0, high: 41 }, F: { low: 0, high: 33 } } },
  { id: 'ggt', cat: '肝膽功能', name: 'γ-GT', aliases: ['r-GT', 'γ-GT', 'GGT', 'r-麩氨醯轉移酵素', 'γ-麩氨醯轉移酵素'], unit: 'U/L', organs: ['liver', 'gallbladder'], ref: { M: { low: 0, high: 60 }, F: { low: 0, high: 40 } } },
  { id: 'alp', cat: '肝膽功能', name: '鹼性磷酸酵素', aliases: ['鹼性磷酸酵素', 'ALK-P', 'ALP', 'Alk-P'], unit: 'U/L', organs: ['liver', 'gallbladder', 'bones'], ref: { low: 40, high: 129 } },
  { id: 'tbil', cat: '肝膽功能', name: '總膽紅素', aliases: ['總膽紅素', 'T-Bil', 'Total Bilirubin', 'T-Bilirubin'], unit: 'mg/dL', organs: ['liver', 'gallbladder'], ref: { low: 0.2, high: 1.2 } },
  { id: 'dbil', cat: '肝膽功能', name: '直接膽紅素', aliases: ['直接膽紅素', 'D-Bil', 'Direct Bilirubin', 'D-Bilirubin'], unit: 'mg/dL', organs: ['liver', 'gallbladder'], ref: { low: 0, high: 0.3 } },
  { id: 'ibil', cat: '肝膽功能', name: '間接膽紅素', aliases: ['間接膽紅素', 'I-Bil', 'Indirect Bilirubin'], unit: 'mg/dL', organs: ['liver', 'blood'], ref: { low: 0.1, high: 0.9 } },

  // ── 胰臟 ──
  { id: 'amylase', cat: '胰臟功能', name: '胰澱粉酶', aliases: ['胰澱粉酶', '澱粉酶', 'Amylase'], unit: 'U/L', organs: ['pancreas'], ref: { low: 28, high: 100 } },

  // ── 腎 ──
  { id: 'bun', cat: '腎功能', name: '尿素氮', aliases: ['尿素氮', 'BUN'], unit: 'mg/dL', organs: ['kidneys'], ref: { low: 6, high: 20 } },
  { id: 'cr', cat: '腎功能', name: '肌酸酐', aliases: ['肌酸酐', 'Creatinine', 'CRE', 'Cr'], unit: 'mg/dL', organs: ['kidneys'], ref: { M: { low: 0.7, high: 1.3 }, F: { low: 0.5, high: 1.0 } } },
  { id: 'egfr', cat: '腎功能', name: 'eGFR 腎絲球過濾率', aliases: ['eGFR', 'GFR', '腎絲球濾過率', '腎絲球過濾率'], unit: 'mL/min/1.73m²', organs: ['kidneys'], ref: { low: 90, high: 200 },
    tiers: [{ below: 60, status: 'abnormal' }, { below: 90, status: 'watch' }, { status: 'normal' }] },

  // ── 電解質 ──
  { id: 'ca', cat: '電解質', name: '鈣', aliases: ['鈣離子', '鈣', 'Ca', 'Calcium'], unit: 'mg/dL', organs: ['bones', 'thyroid'], ref: { low: 8.6, high: 10.2 } },
  { id: 'na', cat: '電解質', name: '鈉', aliases: ['鈉離子', '鈉', 'Na', 'Sodium'], unit: 'mmol/L', organs: ['kidneys'], ref: { low: 136, high: 145 } },
  { id: 'k', cat: '電解質', name: '鉀', aliases: ['鉀離子', '鉀', 'K', 'Potassium'], unit: 'mmol/L', organs: ['kidneys', 'heart'], ref: { low: 3.5, high: 5.1 } },
  { id: 'cl', cat: '電解質', name: '氯', aliases: ['氯離子', '氯', 'Cl', 'Chloride'], unit: 'mmol/L', organs: ['kidneys'], ref: { low: 98, high: 107 } },

  // ── 痛風 ──
  { id: 'ua', cat: '痛風', name: '尿酸', aliases: ['尿酸', 'Uric Acid', 'UA'], unit: 'mg/dL', organs: ['kidneys', 'bones'], ref: { M: { low: 3.4, high: 7.0 }, F: { low: 2.4, high: 6.0 } } },

  // ── 血糖 ──
  { id: 'glucoseAC', cat: '血糖', name: '飯前血糖', aliases: ['飯前血糖', 'Glucose AC', 'AC Sugar', 'GLU-AC', 'Glucose(AC)'], unit: 'mg/dL', organs: ['pancreas', 'vessels'], ref: { low: 70, high: 100 },
    tiers: [{ below: 70, status: 'watch' }, { below: 100, status: 'normal' }, { below: 126, status: 'watch' }, { status: 'abnormal' }] },
  { id: 'hba1c', cat: '血糖', name: '糖化血色素', aliases: ['糖化血色素', 'HbA1c', 'HbA1C', 'A1C'], unit: '%', organs: ['pancreas', 'vessels'], ref: { low: 4.0, high: 5.7 },
    tiers: [{ below: 5.7, status: 'normal' }, { below: 6.5, status: 'watch' }, { status: 'abnormal' }] },

  // ── 血脂 ──
  { id: 'chol', cat: '血脂', name: '總膽固醇', aliases: ['總膽固醇', 'Cholesterol', 'T-CHO', 'T-Cholesterol', 'CHOL'], unit: 'mg/dL', organs: ['vessels', 'coronary'], ref: { low: 0, high: 200 },
    tiers: [{ below: 200, status: 'normal' }, { below: 240, status: 'watch' }, { status: 'abnormal' }] },
  { id: 'tg', cat: '血脂', name: '三酸甘油脂', aliases: ['三酸甘油脂', '三酸甘油酯', 'Triglyceride', 'TG'], unit: 'mg/dL', organs: ['vessels', 'liver', 'pancreas'], ref: { low: 0, high: 150 },
    tiers: [{ below: 150, status: 'normal' }, { below: 200, status: 'watch' }, { status: 'abnormal' }] },
  { id: 'hdl', cat: '血脂', name: '高密度膽固醇 HDL', aliases: ['高密度脂蛋白膽固醇', '高密度膽固醇', 'HDL-C', 'HDL'], unit: 'mg/dL', organs: ['vessels', 'coronary'], ref: { M: { low: 40, high: 200 }, F: { low: 50, high: 200 } } },
  { id: 'ldl', cat: '血脂', name: '低密度膽固醇 LDL', aliases: ['低密度脂蛋白膽固醇', '低密度膽固醇', 'LDL-C', 'LDL'], unit: 'mg/dL', organs: ['vessels', 'coronary'], ref: { low: 0, high: 130 },
    tiers: [{ below: 130, status: 'normal' }, { below: 160, status: 'watch' }, { status: 'abnormal' }] },
  { id: 'cholHdl', cat: '血脂', name: 'CHOL/HDL', aliases: ['CHOL/HDL', 'T-CHO/HDL', '總膽固醇/HDL'], unit: '', organs: ['coronary'], ref: { low: 0, high: 5 } },
  { id: 'ldlHdl', cat: '血脂', name: 'LDL/HDL', aliases: ['LDL/HDL'], unit: '', organs: ['coronary'], ref: { low: 0, high: 3.5 } },

  // ── 心血管風險 ──
  { id: 'cvRisk10', cat: '心血管風險', name: '心血管十年風險', aliases: ['十年風險', '心血管十年風險', '10年風險'], unit: '%', organs: ['heart', 'coronary'], ref: { low: 0, high: 10 },
    tiers: [{ below: 10, status: 'normal' }, { below: 20, status: 'watch' }, { status: 'abnormal' }] },

  // ── 甲狀腺 ──
  { id: 'ft4', cat: '甲狀腺', name: '游離四碘甲狀腺素 Free T4', aliases: ['游離四碘甲狀腺素', 'Free T4', 'FT4', 'F-T4'], unit: 'ng/dL', organs: ['thyroid'], ref: { low: 0.93, high: 1.7 } },
  { id: 'tsh', cat: '甲狀腺', name: '甲狀腺促素 TSH', aliases: ['甲狀腺促素', '甲狀腺刺激素', 'TSH'], unit: 'µIU/mL', organs: ['thyroid'], ref: { low: 0.27, high: 4.2 } },

  // ── 腫瘤標記 ──
  { id: 'cea', cat: '腫瘤標記', name: 'CEA 癌胚胎抗原', aliases: ['CEA', '癌胚胎抗原'], unit: 'ng/mL', organs: ['colon', 'stomach', 'lungs'], ref: { low: 0, high: 5 } },
  { id: 'afp', cat: '腫瘤標記', name: 'AFP 甲型胎兒蛋白', aliases: ['AFP', '甲型胎兒蛋白'], unit: 'ng/mL', organs: ['liver'], ref: { low: 0, high: 20 } },
  { id: 'ca199', cat: '腫瘤標記', name: 'CA19-9', aliases: ['CA199', 'CA19-9', 'CA 19-9'], unit: 'U/mL', organs: ['pancreas', 'gallbladder'], ref: { low: 0, high: 37 } },
  { id: 'ebv', cat: '腫瘤標記', name: 'EBV 鼻咽癌篩檢', aliases: ['EBV', 'EB病毒', 'EBV VCA IgA', 'EBV IgA'], unit: '', organs: ['nasopharynx'], qual: NEG },
  { id: 'ca724', cat: '腫瘤標記', name: 'CA72-4', aliases: ['CA72-4', 'CA 72-4', 'CA724'], unit: 'U/mL', organs: ['stomach'], ref: { low: 0, high: 6.9 } },
  { id: 'cyfra', cat: '腫瘤標記', name: 'Cyfra 21-1', aliases: ['Cyfra21-1', 'Cyfra 21-1', 'CYFRA'], unit: 'ng/mL', organs: ['lungs'], ref: { low: 0, high: 3.3 } },
  { id: 'scc', cat: '腫瘤標記', name: 'SCC 鱗狀上皮細胞癌抗原', aliases: ['SCC'], unit: 'ng/mL', organs: ['lungs', 'stomach'], ref: { low: 0, high: 1.5 } },
  { id: 'ca125', cat: '腫瘤標記', name: 'CA125', aliases: ['CA125', 'CA 125', 'CA-125'], unit: 'U/mL', organs: ['uterus'], ref: { low: 0, high: 35 }, sex: 'F' },
  { id: 'pivka', cat: '腫瘤標記', name: 'PIVKA-II', aliases: ['PIVKA-II', 'PIVKA-Ⅱ', 'PIVKA II', 'PIVKA'], unit: 'mAU/mL', organs: ['liver'], ref: { low: 0, high: 40 } },
  { id: 'bhcg', cat: '腫瘤標記', name: 'β-HCG', aliases: ['β-HCG', 'b-HCG', 'beta-HCG', 'HCG'], unit: 'mIU/mL', organs: ['prostate', 'uterus'], ref: { low: 0, high: 5 } },

  // ── 攝護腺 ──
  { id: 'psa', cat: '攝護腺', name: '總 PSA', aliases: ['Total PSA', 'tPSA', 'PSA'], unit: 'ng/mL', organs: ['prostate'], ref: { low: 0, high: 4 }, sex: 'M' },
  { id: 'fpsa', cat: '攝護腺', name: '游離 PSA', aliases: ['Free PSA', 'fPSA'], unit: 'ng/mL', organs: ['prostate'], info: true, sex: 'M' },
  { id: 'p2psa', cat: '攝護腺', name: 'p2PSA', aliases: ['p2PSA', '[-2]proPSA'], unit: 'pg/mL', organs: ['prostate'], info: true, sex: 'M' },
  { id: 'phi', cat: '攝護腺', name: '攝護腺健康指數 PHI', aliases: ['攝護腺健康指數', 'PHI'], unit: '', organs: ['prostate'], ref: { low: 0, high: 27 },
    tiers: [{ below: 27, status: 'normal' }, { below: 55, status: 'watch' }, { status: 'abnormal' }], sex: 'M' },

  // ── 肝炎 ──
  { id: 'havIgG', cat: '肝炎', name: 'A 型肝炎抗體 IgG', aliases: ['A型肝炎抗體', 'Anti-HAV IgG', 'HAV IgG', 'Anti-HAV'], unit: '', organs: ['liver'], info: true,
    note: '陽性代表曾感染或已接種疫苗、具保護力' },
  { id: 'hbsag', cat: '肝炎', name: 'B 型肝炎表面抗原 HBsAg', aliases: ['B型肝炎表面抗原', 'HBsAg'], unit: '', organs: ['liver'], qual: NEG, note: '陽性代表 B 肝帶原，需定期追蹤' },
  { id: 'antiHbs', cat: '肝炎', name: 'B 型肝炎表面抗體 Anti-HBs', aliases: ['B型肝炎表面抗體', 'Anti-HBs', 'HBsAb'], unit: '', organs: ['liver'], qual: { good: NEG.bad, bad: NEG.good, badStatus: 'watch', cut: 10 }, note: '陽性代表具保護力；陰性可考慮補打疫苗' },
  { id: 'antiHbc', cat: '肝炎', name: 'B 型肝炎核心抗體 Anti-HBc', aliases: ['B型肝炎核心抗體', 'Anti-HBc', 'HBcAb'], unit: '', organs: ['liver'], info: true, note: '陽性代表曾經感染過 B 肝' },
  { id: 'antiHcv', cat: '肝炎', name: 'C 型肝炎抗體 Anti-HCV', aliases: ['C型肝炎', 'Anti-HCV', 'HCV Ab'], unit: '', organs: ['liver'], qual: NEG, note: '陽性需進一步檢驗 HCV RNA' },

  // ── 維生素 ──
  { id: 'vitD', cat: '維生素', name: '維生素 D', aliases: ['維生素D', 'Vit-D', 'Vitamin D', '25-OH Vit D', '25(OH)D'], unit: 'ng/mL', organs: ['bones'], ref: { low: 30, high: 100 },
    tiers: [{ below: 20, status: 'abnormal' }, { below: 30, status: 'watch' }, { below: 100, status: 'normal' }, { status: 'watch' }] },
  { id: 'vitB12', cat: '維生素', name: '維生素 B12', aliases: ['維生素B12', 'Vit-B12', 'Vitamin B12', 'B12'], unit: 'pg/mL', organs: ['blood', 'brain'], ref: { low: 197, high: 771 } },

  // ── 影像數值 ──
  { id: 'cac', cat: '影像數值', name: '冠狀動脈鈣化分數', aliases: ['鈣化分數', 'Calcium Score', 'Agatston', 'CAC'], unit: 'Agatston', organs: ['coronary'], ref: { low: 0, high: 0 },
    tiers: [{ below: 1, status: 'normal' }, { below: 100, status: 'watch' }, { status: 'abnormal' }] },
  { id: 'tScoreSpine', cat: '影像數值', name: '骨密度 T 值（腰椎）', aliases: ['腰椎 T值', 'L-spine T-score', '腰椎T-score'], unit: 'T-score', organs: ['bones', 'spine'], ref: { low: -1, high: 5 },
    tiers: [{ below: -2.5, status: 'abnormal' }, { below: -1, status: 'watch' }, { status: 'normal' }] },
  { id: 'tScoreHip', cat: '影像數值', name: '骨密度 T 值（髖骨）', aliases: ['髖骨 T值', 'Hip T-score', '股骨頸 T值', 'Femur T-score'], unit: 'T-score', organs: ['bones'], ref: { low: -1, high: 5 },
    tiers: [{ below: -2.5, status: 'abnormal' }, { below: -1, status: 'watch' }, { status: 'normal' }] },
];

// 影像 / 內視鏡 / 生理檢查：以「發現」（文字 + 狀態）呈現
export const EXAMS = [
  { id: 'breastUS', name: '乳房超音波', organs: ['breast'], kind: 'US', sex: 'F' },
  { id: 'gynUS', name: '婦科會診（婦科超音波）', organs: ['uterus'], kind: 'US', sex: 'F' },
  { id: 'papHPV', name: '薄層抹片 + HPV', organs: ['uterus'], kind: 'LAB', sex: 'F' },
  { id: 'physical', name: '全身理學檢查', organs: ['body'], kind: 'PE' },
  { id: 'hearing', name: '簡式聽力', organs: ['body'], kind: 'PE' },
  { id: 'colorVision', name: '辨色力', organs: ['eyes'], kind: 'PE' },
  { id: 'abdUS', name: '腹部超音波', organs: ['liver', 'gallbladder', 'pancreas', 'spleen', 'kidneys'], kind: 'US' },
  { id: 'thyroidUS', name: '甲狀腺超音波', organs: ['thyroid'], kind: 'US' },
  { id: 'echo', name: '心臟超音波', organs: ['heart'], kind: 'US' },
  { id: 'egd', name: '胃鏡（食道、胃、十二指腸）', organs: ['stomach'], kind: 'ENDO' },
  { id: 'colonoscopy', name: '大腸鏡', organs: ['colon'], kind: 'ENDO' },
  { id: 'pathology', name: '病理報告（切片 / 息肉）', organs: ['stomach', 'colon'], kind: 'PATH' },
  { id: 'bmd', name: '骨質密度檢查', organs: ['bones', 'spine'], kind: 'DXA' },
  { id: 'ldct', name: '低劑量胸部電腦斷層', organs: ['lungs'], kind: 'CT' },
  { id: 'ccta', name: '電腦斷層冠狀動脈攝影', organs: ['coronary', 'heart'], kind: 'CT' },
  { id: 'brainMRI', name: '頭頸動脈及全腦 MRI / MRA', organs: ['brain', 'headVessels'], kind: 'MR' },
  { id: 'spineMRI', name: '全脊椎 MRI', organs: ['spine'], kind: 'MR' },
  { id: 'abdMRI', name: '腹部 MRI', organs: ['liver', 'pancreas', 'kidneys', 'spleen', 'gallbladder', 'prostate', 'uterus', 'bladder'], kind: 'MR' },
  { id: 'ecg', name: '靜態心電圖', organs: ['heart'], kind: 'ECG' },
];

export const TEST_BY_ID = Object.fromEntries(TESTS.map((t) => [t.id, t]));
export const EXAM_BY_ID = Object.fromEntries(EXAMS.map((e) => [e.id, e]));

export function appliesToSex(item, sex) {
  return !item.sex || !sex || item.sex === sex;
}

export function refFor(test, sex, override) {
  if (override && (override.low != null || override.high != null)) return override;
  if (!test.ref) return null;
  if (test.ref.M || test.ref.F) return test.ref[sex || 'M'] || test.ref.M || test.ref.F;
  return test.ref;
}
