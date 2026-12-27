/** 학습 영역의 장식. 시험일이나 진도 정보는 옆의 텍스트로 제공한다. */
export function StudyIllustration(): JSX.Element {
  return (
    <svg className="study-landscape" viewBox="0 0 360 126" fill="none" aria-hidden="true">
      <circle cx="296" cy="37" r="18" fill="#ffcd79" />
      <g stroke="#98bdec" strokeWidth="1.6" strokeLinecap="round">
        <path d="M180 52h31m-16-5h27m94 7h39m-20-6h25" />
        <path d="M224 22q4 0 6 3 2-4 6-4m8 12q3 0 4 2 2-3 5-3" />
      </g>
      <path
        fill="#dcecff"
        d="M0 114Q23 96 40 101L82 86Q95 81 109 87L137 93Q157 95 182 76L210 61Q217 57 226 62L260 83 300 70 332 52Q346 42 360 47V126H0Z"
      />
      <path
        fill="#bcd9fc"
        d="M0 117Q56 98 90 103T172 94Q185 88 194 91L224 99 267 72Q277 65 289 72L330 90 360 75V126H0Z"
      />
      <path fill="#8fbdf5" d="M78 126Q135 106 155 111T222 100L277 83Q288 79 308 84L360 98V126Z" />
      <g stroke="#204e8b" strokeLinejoin="round">
        <path fill="#fff" d="M259 81h50v7h-50z" />
        <path strokeWidth="3" d="M264 61v20m10-19v19m20-19v19m10-19v19" />
        <path strokeWidth="1.6" d="M260 75h48m-48 3h48m-25-41v7" />
        <path fill="#28599a" d="M248 54Q263 57 283 40Q304 57 320 54L307 63H261Z" />
        <path stroke="#fff" strokeWidth="1.5" d="M254 57q28 6 59 0" />
        <path strokeWidth="3" strokeLinecap="round" d="M269 46q15 3 29 0" />
        <path fill="#528cce" d="M257 61h54v5h-54z" />
      </g>
      <path fill="#508cd7" d="M129 126Q183 120 207 102T271 86Q296 84 316 94L360 115V126Z" />
      <g fill="#295fa6">
        <path d="M182 126Q222 108 271 112T360 87V126Z" />
        <path d="M318 106q-2-19 9-31l2 2q-9 13-7 29m0-15-10-9 2-1 9 6" />
        <path d="M312 79q-2-6 6-7 0-8 10-6 9-5 12 4 8 0 7 7-5 5-17 2t-18 0M299 87q-1-6 6-6 3-7 10-2 7 1 5 7-10 2-21 1" />
      </g>
      <path stroke="#6fa4e2" strokeWidth="2" strokeLinecap="round" d="M32 114h47m11 5h23m2-11h18" />
    </svg>
  );
}
