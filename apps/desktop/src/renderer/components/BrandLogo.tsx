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
    viewBox="120 120 784 784"
    fill="none"
    aria-hidden="true"
    className={`shrink-0 ${className}`}
  >
    <g stroke="currentColor" strokeWidth="80" strokeLinecap="round">
      <line x1="230" y1="562" x2="382" y2="406" />
      <line x1="226" y1="722" x2="570" y2="370" />
      <line x1="378" y1="726" x2="798" y2="298" />
      <line x1="530" y1="730" x2="794" y2="462" />
    </g>
  </svg>
);
