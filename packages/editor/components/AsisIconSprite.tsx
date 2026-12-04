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
  | 'iconoir-menu'
  | 'iconoir-trash'
  | 'iconoir-send'
  | 'iconoir-crosshair'
  | 'iconoir-cursor-pointer'
  | 'iconoir-pin'
  | 'iconoir-settings'
  | 'iconoir-git-branch'
  | 'iconoir-git-merge'
  | 'iconoir-search'
  | 'iconoir-sidebar-collapse'
  | 'iconoir-sidebar-expand'
  | 'iconoir-chat-bubble'
  | 'iconoir-edit-pencil'
  | 'iconoir-archive'
  | 'iconoir-undo'
  | 'iconoir-copy'
  | 'iconoir-palette'
  | 'iconoir-page'
  | 'iconoir-git-compare'
  | 'iconoir-more-vert'
  | 'iconoir-warning-triangle'
  | 'iconoir-refresh'
  | 'iconoir-lock'
  | 'iconoir-bell'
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
    <symbol id="iconoir-menu" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M3 5H21" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 12H21" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 19H21" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-trash" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M20 9L18.005 20.3463C17.8369 21.3026 17.0062 22 16.0353 22H7.96474C6.99379 22 6.1631 21.3026 5.99496 20.3463L4 9" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M21 6L15.375 6M3 6L8.625 6M8.625 6V4C8.625 2.89543 9.52043 2 10.625 2H13.375C14.4796 2 15.375 2.89543 15.375 4V6M8.625 6L15.375 6" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-send" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M22.1525 3.55321L11.1772 21.0044L9.50686 12.4078L2.00002 7.89795L22.1525 3.55321Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.45557 12.4436L22.1524 3.55321" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-crosshair" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <circle cx="12" cy="12" r="7" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 2V6M12 18V22M2 12H6M18 12H22" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-cursor-pointer" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M19.503 10.6321L5.26366 4.15971C4.54463 3.83287 3.80054 4.55297 4.10467 5.28209L10.1264 19.7186C10.4534 20.5026 11.588 20.4328 11.8161 19.6143L13.3834 13.9906C13.457 13.7267 13.6615 13.5193 13.9244 13.4422L19.5892 11.7805C20.4027 11.5419 20.2756 10.9833 19.503 10.6321Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-pin" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M9.5 14.5L3 21" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5.00007 9.48528L14.1925 18.6777L15.8895 16.9806L15.4974 13.1944L21.0065 8.5211L15.1568 2.67141L10.4834 8.18034L6.69713 7.78823L5.00007 9.48528Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-settings" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M12 15C13.6569 15 15 13.6569 15 12C15 10.3431 13.6569 9 12 9C10.3431 9 9 10.3431 9 12C9 13.6569 10.3431 15 12 15Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M19.6224 10.3954L18.5247 7.7448L20 6L18 4L16.2647 5.48295L13.5578 4.36974L12.9353 2H10.981L10.3491 4.40113L7.70441 5.51596L6 4L4 6L5.45337 7.78885L4.3725 10.4463L2 11V13L4.40111 13.6555L5.51575 16.2997L4 18L6 20L7.79116 18.5403L10.397 19.6123L11 22H13L13.6045 19.6132L16.2551 18.5155C16.6969 18.8313 18 20 18 20L20 18L18.5159 16.2494L19.6139 13.598L21.9999 12.9772L22 11L19.6224 10.3954Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-git-branch" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M18 8C19.1046 8 20 7.10457 20 6C20 4.89543 19.1046 4 18 4C16.8954 4 16 4.89543 16 6C16 7.10457 16.8954 8 18 8Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 20C7.10457 20 8 19.1046 8 18C8 16.8954 7.10457 16 6 16C4.89543 16 4 16.8954 4 18C4 19.1046 4.89543 20 6 20Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 16V3" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8 18H9C12.5 18 18 15.9 18 9.5V8" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-git-merge" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M18 20C19.1046 20 20 19.1046 20 18C20 16.8954 19.1046 16 18 16C16.8954 16 16 16.8954 16 18C16 19.1046 16.8954 20 18 20Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 21V7" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 7V9C6 12.5 8.5 18 14.5 18H16" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 7C7.10457 7 8 6.10457 8 5C8 3.89543 7.10457 3 6 3C4.89543 3 4 3.89543 4 5C4 6.10457 4.89543 7 6 7Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-search" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M17 17L21 21" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 11C3 15.4183 6.58172 19 11 19C13.213 19 15.2161 18.1015 16.6644 16.6493C18.1077 15.2022 19 13.2053 19 11C19 6.58172 15.4183 3 11 3C6.58172 3 3 6.58172 3 11Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-sidebar-collapse" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M19 21L5 21C3.89543 21 3 20.1046 3 19L3 5C3 3.89543 3.89543 3 5 3L19 3C20.1046 3 21 3.89543 21 5L21 19C21 20.1046 20.1046 21 19 21Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7.25 10L5.5 12L7.25 14" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.5 21V3" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-sidebar-expand" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M19 21L5 21C3.89543 21 3 20.1046 3 19L3 5C3 3.89543 3.89543 3 5 3L19 3C20.1046 3 21 3.89543 21 5L21 19C21 20.1046 20.1046 21 19 21Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.5 21V3" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5.5 10L7.25 12L5.5 14" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-chat-bubble" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M17 12.5C17.2761 12.5 17.5 12.2761 17.5 12C17.5 11.7239 17.2761 11.5 17 11.5C16.7239 11.5 16.5 11.7239 16.5 12C16.5 12.2761 16.7239 12.5 17 12.5Z" fill="currentColor" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 12.5C12.2761 12.5 12.5 12.2761 12.5 12C12.5 11.7239 12.2761 11.5 12 11.5C11.7239 11.5 11.5 11.7239 11.5 12C11.5 12.2761 11.7239 12.5 12 12.5Z" fill="currentColor" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7 12.5C7.27614 12.5 7.5 12.2761 7.5 12C7.5 11.7239 7.27614 11.5 7 11.5C6.72386 11.5 6.5 11.7239 6.5 12C6.5 12.2761 6.72386 12.5 7 12.5Z" fill="currentColor" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 13.8214 2.48697 15.5291 3.33782 17L2.5 21.5L7 20.6622C8.47087 21.513 10.1786 22 12 22Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-edit-pencil" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M14.3632 5.65156L15.8431 4.17157C16.6242 3.39052 17.8905 3.39052 18.6716 4.17157L20.0858 5.58579C20.8668 6.36683 20.8668 7.63316 20.0858 8.41421L18.6058 9.8942M14.3632 5.65156L4.74749 15.2672C4.41542 15.5993 4.21079 16.0376 4.16947 16.5054L3.92738 19.2459C3.87261 19.8659 4.39148 20.3848 5.0115 20.33L7.75191 20.0879C8.21972 20.0466 8.65806 19.8419 8.99013 19.5099L18.6058 9.8942M14.3632 5.65156L18.6058 9.8942" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-archive" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M7 6L17 6" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7 9L17 9" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9 17H15" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 12H2.6C2.26863 12 2 12.2686 2 12.6V21.4C2 21.7314 2.26863 22 2.6 22H21.4C21.7314 22 22 21.7314 22 21.4V12.6C22 12.2686 21.7314 12 21.4 12H21M3 12V2.6C3 2.26863 3.26863 2 3.6 2H20.4C20.7314 2 21 2.26863 21 2.6V12M3 12H21" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-undo" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M4.5 8C8.5 8 11 8 15 8C15 8 15 8 15 8C15 8 20 8 20 12.7059C20 18 15 18 15 18C11.5714 18 9.71429 18 6.28571 18" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7.5 11.5C6.13317 10.1332 5.36683 9.36683 4 8C5.36683 6.63317 6.13317 5.86683 7.5 4.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-copy" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M19.4 20H9.6C9.26863 20 9 19.7314 9 19.4V9.6C9 9.26863 9.26863 9 9.6 9H19.4C19.7314 9 20 9.26863 20 9.6V19.4C20 19.7314 19.7314 20 19.4 20Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M15 9V4.6C15 4.26863 14.7314 4 14.4 4H4.6C4.26863 4 4 4.26863 4 4.6V14.4C4 14.7314 4.26863 15 4.6 15H9" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-palette" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.5-3.3 1.6 1.6 0 0 1 1.2-2.7H18a3 3 0 0 0 3-3c0-5-4-9-9-9Z" />
      <circle cx="7.5" cy="11" r=".8" fill="currentColor" /><circle cx="10" cy="7.5" r=".8" fill="currentColor" /><circle cx="14" cy="7.5" r=".8" fill="currentColor" /><circle cx="17" cy="11" r=".8" fill="currentColor" />
    </symbol>
    <symbol id="iconoir-page" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M4 21.4V2.6C4 2.26863 4.26863 2 4.6 2H16.2515C16.4106 2 16.5632 2.06321 16.6757 2.17574L19.8243 5.32426C19.9368 5.43679 20 5.5894 20 5.74853V21.4C20 21.7314 19.7314 22 19.4 22H4.6C4.26863 22 4 21.7314 4 21.4Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8 10L16 10" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8 18L16 18" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8 14L12 14" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M16 2V5.4C16 5.73137 16.2686 6 16.6 6H20" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-git-compare" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M18 21C19.1046 21 20 20.1046 20 19C20 17.8954 19.1046 17 18 17C16.8954 17 16 17.8954 16 19C16 20.1046 16.8954 21 18 21Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 7C7.10457 7 8 6.10457 8 5C8 3.89543 7.10457 3 6 3C4.89543 3 4 3.89543 4 5C4 6.10457 4.89543 7 6 7Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M18 17V7C18 7 18 5 16 5H13" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 7V17C6 17 6 19 8 19H11" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M15.0005 7.50012L12.5005 5.00012L15.0005 2.50012" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8.5 16.5L11 19L8.5 21.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-more-vert" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M12 12.5C12.2761 12.5 12.5 12.2761 12.5 12C12.5 11.7239 12.2761 11.5 12 11.5C11.7239 11.5 11.5 11.7239 11.5 12C11.5 12.2761 11.7239 12.5 12 12.5Z" fill="currentColor" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 20.5C12.2761 20.5 12.5 20.2761 12.5 20C12.5 19.7239 12.2761 19.5 12 19.5C11.7239 19.5 11.5 19.7239 11.5 20C11.5 20.2761 11.7239 20.5 12 20.5Z" fill="currentColor" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 4.5C12.2761 4.5 12.5 4.27614 12.5 4C12.5 3.72386 12.2761 3.5 12 3.5C11.7239 3.5 11.5 3.72386 11.5 4C11.5 4.27614 11.7239 4.5 12 4.5Z" fill="currentColor" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-warning-triangle" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M20.0429 21H3.95705C2.41902 21 1.45658 19.3364 2.22324 18.0031L10.2662 4.01533C11.0352 2.67792 12.9648 2.67791 13.7338 4.01532L21.7768 18.0031C22.5434 19.3364 21.581 21 20.0429 21Z" stroke="currentColor" strokeLinecap="round" />
      <path d="M12 9V13" stroke="currentColor" strokeLinecap="round" />
      <path d="M12 17.01L12.01 16.9989" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-refresh" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M21.8883 13.5C21.1645 18.3113 17.013 22 12 22C6.47715 22 2 17.5228 2 12C2 6.47715 6.47715 2 12 2C16.1006 2 19.6248 4.46819 21.1679 8" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M17 8H21.4C21.7314 8 22 7.73137 22 7.4V3" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-lock" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M16 12H17.4C17.7314 12 18 12.2686 18 12.6V19.4C18 19.7314 17.7314 20 17.4 20H6.6C6.26863 20 6 19.7314 6 19.4V12.6C6 12.2686 6.26863 12 6.6 12H8M16 12V8C16 6.66667 15.2 4 12 4C8.8 4 8 6.66667 8 8V12M16 12H8" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="iconoir-bell" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M18 8.4C18 6.70261 17.3679 5.07475 16.2426 3.87452C15.1174 2.67428 13.5913 2 12 2C10.4087 2 8.88258 2.67428 7.75736 3.87452C6.63214 5.07475 6 6.70261 6 8.4C6 15.8667 3 18 3 18H21C21 18 18 15.8667 18 8.4Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M13.73 21C13.5542 21.3031 13.3019 21.5547 12.9982 21.7295C12.6946 21.9044 12.3504 21.9965 12 21.9965C11.6496 21.9965 11.3054 21.9044 11.0018 21.7295C10.6982 21.5547 10.4458 21.3031 10.27 21" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="review-chat-icon" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M5 4H19A2 2 0 0 1 21 6V15A2 2 0 0 1 19 17H8L3 21V6A2 2 0 0 1 5 4Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </symbol>
    <symbol id="review-options-icon" viewBox="0 0 24 24" fill="none" strokeWidth="1.5">
      <path d="M5 12H5.01M12 12H12.01M19 12H19.01" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </symbol>
  </svg>
);
