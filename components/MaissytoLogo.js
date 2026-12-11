// Logo de Maissyto: la Arepita (arepa sonriente con marcas de parrilla).
export default function MaissytoLogo({ size = 32, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={className} role="img" aria-label="Maissyto">
      <circle cx="32" cy="33" r="27" fill="#E39A14" />
      <circle cx="32" cy="31" r="26" fill="#F5BE3A" />
      <ellipse cx="24" cy="21" rx="9" ry="5" fill="#FBD873" opacity=".8" />
      <path d="M41 14l7 7M45 12l6 6" stroke="#B9701C" strokeWidth="2.6" strokeLinecap="round" opacity=".55" />
      <circle cx="21.5" cy="34" r="3" fill="#C41230" opacity=".3" />
      <circle cx="42.5" cy="34" r="3" fill="#C41230" opacity=".3" />
      <ellipse cx="25" cy="28" rx="2.8" ry="3.6" fill="#1C1B19" />
      <ellipse cx="39" cy="28" rx="2.8" ry="3.6" fill="#1C1B19" />
      <circle cx="26" cy="26.6" r="1" fill="#fff" />
      <circle cx="40" cy="26.6" r="1" fill="#fff" />
      <path d="M26.5 36.5q5.5 5 11 0" fill="none" stroke="#1C1B19" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  )
}
