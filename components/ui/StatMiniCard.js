const TONE_TEXT = {
  default: 'text-gray-800',
  brand: 'text-brand',
  green: 'text-green-600',
  red: 'text-red-600',
  amber: 'text-amber-600',
}

export default function StatMiniCard({ label, value, tone = 'default' }) {
  return (
    <div className="bg-white rounded-2xl shadow-sm p-5 text-center min-w-0">
      <span className="cifra-caja"><span className={`cifra font-black ${TONE_TEXT[tone] || TONE_TEXT.default}`} style={{ '--cifra-max': '20px' }}>{value}</span></span>
      <p className="text-xs text-gray-500 mt-1">{label}</p>
    </div>
  )
}
