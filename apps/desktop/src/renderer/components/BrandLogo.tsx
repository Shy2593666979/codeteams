import React from "react";

interface BrandLogoProps {
  size?: number;
  className?: string;
}

/** Official CodeTeams transparent vector logo mark */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 24,
  className = "text-[#141518]",
}) => (
  <svg
    width={size}
    height={size}
    viewBox="150 135 700 700"
    fill="none"
    aria-hidden="true"
    className={`shrink-0 ${className}`}
  >
    <g fill="currentColor">
      <path d="M 242 687 C 212 687 194 662 194 624 C 194 522 222 418 268 352 C 299 306 328 282 364 282 C 414 282 456 388 500 388 C 544 388 586 282 636 282 C 672 282 701 306 732 352 C 778 418 806 522 806 624 C 806 662 788 687 758 687 C 728 687 711 664 711 628 C 711 545 696 472 664 430 C 651 413 640 406 630 406 C 594 406 560 503 500 503 C 440 503 406 406 370 406 C 360 406 349 413 336 430 C 304 472 289 545 289 628 C 289 664 272 687 242 687 Z" />
      <circle cx="425" cy="605" r="39.5" />
      <circle cx="575" cy="605" r="39.5" />
    </g>
  </svg>
);
