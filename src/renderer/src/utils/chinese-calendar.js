const SOLAR_LABELS = {
  '01-01': '元旦',
  '03-08': '妇女节',
  '05-01': '劳动节',
  '06-01': '儿童节',
  '08-01': '建军节',
  '09-10': '教师节',
  '10-01': '国庆节'
}

const LUNAR_DAY_LABELS = [
  '',
  '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'
]

export function lunarLabel(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  try {
    return new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
      month: 'long',
      day: 'numeric'
    }).format(date)
  } catch {
    return ''
  }
}

export function lunarDayLabel(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  try {
    const parts = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
      day: 'numeric'
    }).formatToParts(date)
    const day = Number(parts.find((part) => part.type === 'day')?.value)
    return LUNAR_DAY_LABELS[day] || `${day}日`
  } catch {
    return ''
  }
}

export function solarFestivalLabel(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return SOLAR_LABELS[
    `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  ] || ''
}
