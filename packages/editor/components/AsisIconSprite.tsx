import React from 'react';

/**
 * Iconoir v7.12.2 (39834e3f193bc0cca2c36bebb6a650471977433d)
 * https://github.com/iconoir-icons/iconoir — MIT License, Copyright (c) 2021 Luca Burgio
 */

export type AsisIconId =
  | 'iconoir-pine-tree'
  | 'iconoir-list-select'
  | 'iconoir-spark'
  | 'iconoir-folder'
  | 'iconoir-check-circle'
  | 'iconoir-nav-arrow-down'
  | 'iconoir-nav-arrow-right'
  | 'iconoir-arrow-right'
  | 'iconoir-xmark'
  | 'iconoir-check'
  | 'iconoir-send'
  | 'iconoir-crosshair'
  | 'iconoir-pin'
  | 'review-chat-icon'
  | 'review-options-icon';

export const AsisIcon: React.FC<{
  id: AsisIconId;
  className?: string;
}> = ({ id, className = 'ui-icon' }) => (
  <svg className={className} aria-hidden="true" focusable="false">
    <use href={`#${id}`} />
  </svg>
);

export const AsisIconSprite: React.FC = () => (
  <svg className="iconoir-sprite" aria-hidden="true" focusable="false" width="0" height="0">
    <symbol id="iconoir-pine-tree" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M12 2L7 6.64286C7 6.64286 10.0424 7 12 7C13.9576 7 17 6.64286 17 6.64286L12 2Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8.5 7L5 10.9394C5 10.9394 7.625 12 12 12C16.375 12 19 10.9394 19 10.9394L15.5 7" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6.5 11.5L3 15.5231C3 15.5231 5.7 18 12 18C18.3 18 21 15.5231 21 15.5231L17.5 11.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 22L12 19" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-list-select" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M9 6L20 6" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 6.01L5.01 5.99889" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 12.01L5.01 11.9989" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.80005 17.8L4.60005 18.6L6.60004 16.6" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9 12L20 12" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9 18L20 18" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-spark" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M3 12C9.26752 12 12 9.36306 12 3C12 9.36306 14.7134 12 21 12C14.7134 12 12 14.7134 12 21C12 14.7134 9.26752 12 3 12Z" stroke="currentColor" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-folder" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M2 11V4.6C2 4.26863 2.26863 4 2.6 4H8.77805C8.92127 4 9.05977 4.05124 9.16852 4.14445L12.3315 6.85555C12.4402 6.94876 12.5787 7 12.722 7H21.4C21.7314 7 22 7.26863 22 7.6V11M2 11V19.4C2 19.7314 2.26863 20 2.6 20H21.4C21.7314 20 22 19.7314 22 19.4V11M2 11H22" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-check-circle" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M7 12.5L10 15.5L17 8.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 17.5228 6.47715 22 12 22Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-nav-arrow-down" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M6 9L12 15L18 9" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-nav-arrow-right" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M9 6L15 12L9 18" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-arrow-right" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M3 12L21 12M21 12L12.5 3.5M21 12L12.5 20.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-xmark" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M6.75827 17.2426L12.0009 12M17.2435 6.75736L12.0009 12M12.0009 12L6.75827 6.75736M12.0009 12L17.2435 17.2426" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-check" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M5 13L9 17L19 7" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-send" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M22.1525 3.55321L11.1772 21.0044L9.50686 12.4078L2.00002 7.89795L22.1525 3.55321Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.45557 12.4436L22.1524 3.55321" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-crosshair" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <circle cx="12" cy="12" r="7" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 2V6M12 18V22M2 12H6M18 12H22" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-pin" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M9.5 14.5L3 21" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5.00007 9.48528L14.1925 18.6777L15.8895 16.9806L15.4974 13.1944L21.0065 8.5211L15.1568 2.67141L10.4834 8.18034L6.69713 7.78823L5.00007 9.48528Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="review-chat-icon" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M5 4H19A2 2 0 0 1 21 6V15A2 2 0 0 1 19 17H8L3 21V6A2 2 0 0 1 5 4Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="review-options-icon" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M5 12H5.01M12 12H12.01M19 12H19.01" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </symbol>
  </svg>
);
