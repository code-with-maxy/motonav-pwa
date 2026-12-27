import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import motonavIcon from './assets/motonav-icon.svg';
import {
  Place, PlacePoint, RouteData, Poi,
  fmtDist, fmtDur, arrivalTime, hav, bearingDeg, shortestLerp, lev, normQ, fuzzyFilter,
  searchPlacesP, reverseLabel, poiSearch, fetchRoutes, buildRouteData, svgUseStr, POI_DEFS,
} from './lib';
import { TurnAlertEngine } from './turnAlerts';
import { HudBleController, bleAvailable, type HudBlePhase, type HudBleStatus } from './ble/transport';

/* ---------- SVG sprite (stroke icons, currentColor) ---------- */
function Sprite() {
  const s = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  const f = { fill: 'currentColor' } as const;
  return (
    <svg width="0" height="0" style={{position:'absolute'}} aria-hidden="true"><defs><symbol id="i-nav" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><path d="M18 16.9208C19.1395 16.8215 19.9218 16.5974 20.5376 16.092C20.7401 15.9258 20.9258 15.7401 21.092 15.5376C22 14.4312 22 12.7875 22 9.5C22 6.21252 22 4.56878 21.092 3.46243C20.9258 3.25989 20.7401 3.07418 20.5376 2.90796C19.4312 2 17.7875 2 14.5 2H9.5C6.21252 2 4.56878 2 3.46243 2.90796C3.25989 3.07418 3.07418 3.25989 2.90796 3.46243C2 4.56878 2 6.21252 2 9.5C2 12.7875 2 14.4312 2.90796 15.5376C3.07418 15.7401 3.25989 15.9258 3.46243 16.092C4.07821 16.5974 4.86048 16.8215 6 16.9208"/><path d="M13.932 16.5295L15.2673 19.2006C15.7791 20.2245 16.0351 20.7365 15.9961 21.0588C15.9399 21.5245 15.5896 21.9006 15.1292 21.9897C14.8105 22.0514 14.2818 21.8324 13.2243 21.3943C12.8331 21.2322 12.6375 21.1512 12.4371 21.1097C12.1487 21.0501 11.8513 21.0501 11.5629 21.1097C11.3625 21.1512 11.1669 21.2322 10.7757 21.3943C9.71822 21.8324 9.18949 22.0514 8.87082 21.9897C8.41041 21.9006 8.06013 21.5245 8.00387 21.0588C7.96493 20.7365 8.22086 20.2245 8.73273 19.2006L10.068 16.5295C10.911 14.8432 11.3325 14 12 14C12.6675 14 13.089 14.8432 13.932 16.5295Z"/><path d="M20.8155 3.16016L13.9995 10.5005M13.9995 10.5005L20.8705 15.7856M13.9995 10.5005L3.41992 2.94336"/></g></symbol><symbol id="i-locate" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><path d="M20 12C20 16.4183 16.4183 20 12 20C7.58172 20 4 16.4183 4 12C4 7.58172 7.58172 4 12 4C16.4183 4 20 7.58172 20 12Z"/><path d="M15 12C15 13.6569 13.6569 15 12 15C10.3431 15 9 13.6569 9 12C9 10.3431 10.3431 9 12 9C13.6569 9 15 10.3431 15 12Z"/><path d="M2 12L4 12"/><path d="M20 12L22 12"/><path d="M12 4V2"/><path d="M12 22V20"/></g></symbol><symbol id="i-swap" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5"><path d="M10 4L10 20L4 14.5"/><path d="M14 20L14 4L20 9.5"/></g></symbol><symbol id="i-car" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><path d="M18.6875 20.8433V18.4839C19.7835 18.4766 20.4976 18.4318 21.001 18.1574V20.8433C21.001 21.3886 21.001 21.6612 20.8316 21.8306C20.6622 22 20.3895 22 19.8442 22C19.2989 22 19.0263 22 18.8569 21.8306C18.6875 21.6612 18.6875 21.3886 18.6875 20.8433Z"/><path d="M3 20.8433V18.1574C3.50341 18.4318 4.21747 18.4766 5.31348 18.4839V20.8433C5.31348 21.3886 5.31348 21.6612 5.14408 21.8306C4.97468 22 4.70203 22 4.15674 22C3.61145 22 3.3388 22 3.1694 21.8306C3 21.6612 3 21.3886 3 20.8433Z"/><path d="M6 18.4854H18C19.8856 18.4854 20.8284 18.4854 21.4142 17.8285C22 17.1716 22 16.1144 22 14C22 11.8856 22 10.8284 21.4142 10.1715C20.8284 9.51465 19.8856 9.51465 18 9.51465H6C4.11438 9.51465 3.17157 9.51465 2.58579 10.1715C2 10.8284 2 11.8856 2 14C2 16.1144 2 17.1716 2.58579 17.8285C3.17157 18.4854 4.11438 18.4854 6 18.4854Z"/><path d="M6.25586 13C6.25586 13.4142 5.92007 13.75 5.50586 13.75C5.09165 13.75 4.75586 13.4142 4.75586 13C4.75586 12.5858 5.09165 12.25 5.50586 12.25C5.92007 12.25 6.25586 12.5858 6.25586 13Z"/><path d="M19.2734 13C19.2734 13.4142 18.9377 13.75 18.5234 13.75C18.1092 13.75 17.7734 13.4142 17.7734 13C17.7734 12.5858 18.1092 12.25 18.5234 12.25C18.9377 12.25 19.2734 12.5858 19.2734 13Z"/><path d="M17.9995 9.51465C19.1727 9.51465 19.9809 9.51465 20.5652 9.67284C20.5652 7.30664 19.1982 3.47016 18.1927 2.73508C17.1873 2 16.0022 2 12.7656 2H11.2334C7.99683 2 6.81181 2 5.80633 2.73508C4.80085 3.47017 3.43359 7.3067 3.43359 9.6729C4.01795 9.51465 4.82622 9.51465 5.99953 9.51465H17.9995Z"/></g></symbol><symbol id="i-bike" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5"><path d="M9.3 15.475C9.3 17.4908 7.6658 19.125 5.65 19.125C3.6342 19.125 2 17.4908 2 15.475C2 13.4592 3.6342 11.825 5.65 11.825C7.6658 11.825 9.3 13.4592 9.3 15.475Z"/><path d="M21.9992 15.475C21.9992 17.4908 20.365 19.125 18.3492 19.125C16.3334 19.125 14.6992 17.4908 14.6992 15.475C14.6992 13.4592 16.3334 11.825 18.3492 11.825C20.365 11.825 21.9992 13.4592 21.9992 15.475Z"/><path d="M5.65039 15.475C6.80039 11.075 8.40039 8.77502 11.0004 8.77502H16.2962"/><path d="M5.65039 15.475H8.30039C9.71459 15.475 10.4217 15.475 11.1237 15.1228C11.8257 14.7706 12.2483 14.2037 13.0937 13.07L16.2962 8.77502"/><path d="M8.30078 5.17499L9.24568 9.19459"/><path d="M6.90039 5.17499H9.90039"/><path d="M18.3493 15.475L15.3338 5.6399C15.2233 5.2793 15.168 5.099 15.2508 4.987C15.3336 4.875 15.5222 4.875 15.8993 4.875H17.9993"/></g></symbol><symbol id="i-walk" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><circle cx="11.5" cy="4.5" r="2.5"/><path strokeLinejoin="round" d="M10.5 10L10.3413 11.5869C10.1722 13.2776 10.0877 14.123 10.2784 14.9346C10.4691 15.7462 10.9212 16.4655 11.8255 17.904L11.8255 17.904L14.4004 22M10.5 10H10.2087C8.67043 10 7.9013 10 7.35289 10.4399C6.80448 10.8798 6.63763 11.6306 6.30394 13.1323L6 14.5M10.5 10H12.2698C12.43 10 12.5101 10 12.5815 10.0051C13.3916 10.0632 14.0862 10.6055 14.3391 11.3774C14.3614 11.4455 14.3808 11.5231 14.4196 11.6785C14.4717 11.8869 14.4978 11.9911 14.5269 12.0752C14.8633 13.0449 15.8792 13.6025 16.8779 13.3657C16.9645 13.3452 17.0664 13.3112 17.2702 13.2433L18 13"/><path d="M9 17.5L6 22"/></g></symbol><symbol id="i-fuel" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><path d="M16 22V8C16 5.17157 16 3.75736 15.1213 2.87868C14.2426 2 12.8284 2 10 2H9C6.17157 2 4.75736 2 3.87868 2.87868C3 3.75736 3 5.17157 3 8V22"/><path d="M8 6H11C11.9428 6 12.4142 6 12.7071 6.29289C13 6.58579 13 7.05719 13 8C13 8.94281 13 9.41421 12.7071 9.70711C12.4142 10 11.9428 10 11 10H8C7.05719 10 6.58579 10 6.29289 9.70711C6 9.41421 6 8.94281 6 8C6 7.05719 6 6.58579 6.29289 6.29289C6.58579 6 7.05719 6 8 6Z"/><path d="M7 17H12"/><path d="M17 22H2"/><path d="M19.5 4L20.7331 4.98647C20.8709 5.09673 20.9398 5.15186 21.0025 5.20805C21.5937 5.73807 21.9508 6.48086 21.9953 7.27364C22 7.35769 22 7.44594 22 7.62244V18.5C22 19.3284 21.3284 20 20.5 20C19.6716 20 19 19.3284 19 18.5V18.4286C19 17.6396 18.3604 17 17.5714 17H16"/><path d="M22 8H20.5C19.6716 8 19 8.67157 19 9.5V11.9189C19 12.5645 19.4131 13.1377 20.0257 13.3419L22 14"/></g></symbol><symbol id="i-hotel" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><path d="M19 20V18.5M5 20V18.5"/><path d="M5 18H19C19.9319 18 20.3978 18 20.7654 17.8478C21.2554 17.6448 21.6448 17.2554 21.8478 16.7654C22 16.3978 22 15.9319 22 15C22 14.0681 22 13.6022 21.8478 13.2346C21.6448 12.7446 21.2554 12.3552 20.7654 12.1522C20.3978 12 19.9319 12 19 12H5C4.06812 12 3.60218 12 3.23463 12.1522C2.74458 12.3552 2.35523 12.7446 2.15224 13.2346C2 13.6022 2 14.0681 2 15C2 15.9319 2 16.3978 2.15224 16.7654C2.35523 17.2554 2.74458 17.6448 3.23463 17.8478C3.60218 18 4.06812 18 5 18Z"/><path d="M21 12C21 8.22876 21 6.34315 19.8284 5.17157C18.6569 4 16.7712 4 13 4H11C7.22876 4 5.34315 4 4.17157 5.17157C3 6.34315 3 8.22876 3 12"/><path d="M18.5 12V10.5C18.5 8.61438 18.5 7.67157 17.9142 7.08579C17.3284 6.5 16.3856 6.5 14.5 6.5H9.5C7.61438 6.5 6.67157 6.5 6.08579 7.08579C5.5 7.67157 5.5 8.61438 5.5 10.5V12"/><path d="M12 7V12"/></g></symbol><symbol id="i-food" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5"><path d="M5.5 2.41028V7.58728C5.5 9.50778 7.05 10.5933 7.05 11.9293L6.8 20.1123C6.75 21.2813 7.35 21.9493 8.15 21.9493C8.95 21.9493 9.55 21.2813 9.5 20.1123L9.25 11.9293C9.25 10.5933 10.8 9.50778 10.8 7.58728V2.41028"/><path d="M5.5 7.58728C6.75 8.47798 9.55 8.47798 10.8 7.58728"/><path d="M8.1499 2.41028V8.25528"/><path d="M17.1999 21.9493C16.0999 21.9493 15.8499 21.1143 15.8999 19.9453L15.9999 13.7663C16.0499 13.0148 15.0499 12.7643 14.5499 11.5953C13.9499 9.84181 14.5499 5.75031 16.9499 2.41031C17.4499 1.74231 18.4999 1.99281 18.4999 3.24531V19.9453C18.4999 21.1143 18.1999 21.9493 17.1999 21.9493Z"/></g></symbol><symbol id="i-cafe" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><path d="M9.61333 22H10.3867C13.0475 22 14.3779 22 15.2429 21.1907C16.1079 20.3815 16.1964 19.054 16.3734 16.3991L16.7156 11.2661C16.8489 9.26687 16.9155 8.26726 16.3227 7.63363C15.7299 7 14.7281 7 12.7245 7H7.27555C5.27191 7 4.27009 7 3.67729 7.63363C3.08449 8.26726 3.15113 9.26687 3.28441 11.2661L3.62662 16.3991C3.80361 19.054 3.89211 20.3815 4.75712 21.1907C5.62212 22 6.95253 22 9.61333 22Z"/><path d="M16.2574 18H3.74268"/><path d="M6.05081 5.06131L6.46143 4.48565C6.6882 4.16771 6.61431 3.72614 6.29638 3.49936C5.97845 3.27258 5.90455 2.83101 6.13133 2.51307L6.54195 1.93741M14.0508 5.06131L14.4614 4.48565C14.6882 4.16771 14.6143 3.72614 14.2964 3.49936C13.9784 3.27258 13.9046 2.83101 14.1313 2.51307L14.5419 1.93741M10.0508 5.06131L10.4614 4.48565C10.6882 4.16771 10.6143 3.72614 10.2964 3.49936C9.97845 3.27258 9.90455 2.83101 10.1313 2.51307L10.5419 1.93741"/><path d="M16.3329 17H17.9999C20.2091 17 21.9999 15.2091 21.9999 13C21.9999 10.7909 20.2091 9 17.9999 9H16.7955"/></g></symbol><symbol id="i-parking" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><path d="M22 22L2 22"/><path d="M3 22V11.3472C3 10.4903 3.36644 9.67426 4.00691 9.10496L10.0069 3.77163C11.1436 2.76126 12.8564 2.76126 13.9931 3.77163L19.9931 9.10496C20.6336 9.67426 21 10.4903 21 11.3472V22"/><path d="M10 9H14"/><path d="M9 15.5H15"/><path d="M9 18.5H15"/><path d="M18 22V16C18 14.1144 18 13.1716 17.4142 12.5858C16.8284 12 15.8856 12 14 12H10C8.11438 12 7.17157 12 6.58579 12.5858C6 13.1716 6 14.1144 6 16V22"/></g></symbol><symbol id="i-medical" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><path d="M18 12H17.1986C16.3689 12 15.9541 12 15.6102 12.1947C15.2664 12.3894 15.0529 12.7451 14.6261 13.4565L14.6261 13.4565L14.5952 13.508C14.1976 14.1707 13.9987 14.5021 13.7095 14.4967C13.4202 14.4912 13.2339 14.1526 12.8615 13.4754L11.1742 10.4076C10.8269 9.77618 10.6533 9.46046 10.3759 9.44549C10.0986 9.43052 9.892 9.7257 9.47875 10.3161L9.19573 10.7204L9.19573 10.7204C8.75681 11.3474 8.53734 11.6609 8.21173 11.8305C7.88612 12 7.50342 12 6.73803 12H6"/><path strokeLinejoin="round" d="M2 9.26044C2 13.0079 6.01943 16.9714 8.96173 19.3707C10.2937 20.4569 10.9597 21 12 21C13.0403 21 13.7063 20.4569 15.0383 19.3707C17.9806 16.9714 22 13.008 22 9.2604C22 3.34931 16.4998 0.662637 12 5.49877C7.50016 0.662637 2 3.3495 2 9.26044Z"/></g></symbol><symbol id="i-bolt" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5" d="M8.73167 5.77133L5.66953 9.91436C4.3848 11.6526 3.74244 12.5217 4.09639 13.205C4.10225 13.2164 4.10829 13.2276 4.1145 13.2387C4.48945 13.9117 5.59888 13.9117 7.81775 13.9117C9.05079 13.9117 9.6673 13.9117 10.054 14.2754L10.074 14.2946C10.4526 14.6662 10.4526 15.2585 10.4526 16.4433L10.4525 16.7528C10.4525 20.0375 10.4525 21.6798 11.3758 21.9628C12.2992 22.2458 13.2889 20.9067 15.2683 18.2287L18.3304 14.0857C19.6152 12.3475 20.2576 11.4784 19.9036 10.795C19.8977 10.7837 19.8917 10.7724 19.8855 10.7613C19.5106 10.0884 18.4011 10.0884 16.1822 10.0884C14.9492 10.0884 14.3327 10.0884 13.946 9.72466L13.926 9.70541C13.5474 9.33386 13.5474 8.74151 13.5474 7.55682V7.24712C13.5474 3.96249 13.5474 2.32018 12.6241 2.03721C11.7007 1.75425 10.711 3.09327 8.73167 5.77133Z"/></symbol><symbol id="i-atm" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><path d="M10 20H14C17.7712 20 19.6569 20 20.8284 18.8284C22 17.6569 22 15.7712 22 12C22 8.22876 22 6.34315 20.8284 5.17157C19.6569 4 17.7712 4 14 4H10C6.22876 4 4.34315 4 3.17157 5.17157C2 6.34315 2 8.22876 2 12C2 15.7712 2 17.6569 3.17157 18.8284C4.34315 20 6.22876 20 10 20Z"/><path d="M10 16H6"/><path d="M14 16H12.5"/><path d="M2 10L22 10"/></g></symbol><symbol id="i-reroute" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M18.364 8.05026L17.6569 7.34315C14.5327 4.21896 9.46734 4.21896 6.34315 7.34315C3.21895 10.4673 3.21895 15.5327 6.34315 18.6569C9.46734 21.7811 14.5327 21.7811 17.6569 18.6569C19.4737 16.84 20.234 14.3668 19.9377 12.0005M18.364 3.80762V8.05026H14.1213"/></symbol><symbol id="i-alt" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><path d="M6.14214 17.8579C3.38071 15.0964 2 13.7157 2 12C2 10.2843 3.38071 8.90356 6.14214 6.14214C8.90356 3.38071 10.2843 2 12 2C13.7157 2 15.0964 3.38071 17.8579 6.14214C20.6193 8.90356 22 10.2843 22 12C22 13.7157 20.6193 15.0964 17.8579 17.8579C15.0964 20.6193 13.7157 22 12 22C10.2843 22 8.90356 20.6193 6.14214 17.8579Z"/><path strokeLinejoin="round" d="M13.3333 14L16 11.5L13.3333 9M16 11.5L10.6667 11.5C9.77778 11.5 8 12 8 14"/></g></symbol><symbol id="i-play" viewBox="0 0 24 24"><path fill="currentColor" d="M20.4086 9.35258C22.5305 10.5065 22.5305 13.4935 20.4086 14.6474L7.59662 21.6145C5.53435 22.736 3 21.2763 3 18.9671L3 5.0329C3 2.72368 5.53435 1.26402 7.59661 2.38548L20.4086 9.35258Z"/></symbol><symbol id="i-stop" viewBox="0 0 24 24"><path fill="currentColor" d="M2 12C2 7.28595 2 4.92893 3.46447 3.46447C4.92893 2 7.28595 2 12 2C16.714 2 19.0711 2 20.5355 3.46447C22 4.92893 22 7.28595 22 12C22 16.714 22 19.0711 20.5355 20.5355C19.0711 22 16.714 22 12 22C7.28595 22 4.92893 22 3.46447 20.5355C2 19.0711 2 16.714 2 12Z"/></symbol><symbol id="i-demo" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><circle cx="12" cy="12" r="10"/><path d="M9 9.21316L9 14.7868C9 15.7105 9.93371 16.2944 10.6935 15.8458L15.4137 13.059C16.1954 12.5974 16.1954 11.4026 15.4137 10.941L10.6935 8.15419C9.93371 7.70561 9 8.28947 9 9.21316Z"/></g></symbol><symbol id="i-ar" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><circle cx="12" cy="13" r="3"/><path d="M14.2222 21H9.77778C6.65675 21 5.09624 21 3.97524 20.2646C3.48995 19.9462 3.07328 19.5371 2.74902 19.0607C2 17.9601 2 16.4279 2 13.3636C2 10.2994 2 8.76721 2.74902 7.6666C3.07328 7.19014 3.48995 6.78104 3.97524 6.46268C4.69555 5.99013 5.59733 5.82123 6.978 5.76086C7.63685 5.76086 8.20412 5.27068 8.33333 4.63636C8.52715 3.68489 9.37805 3 10.3663 3H13.6337C14.6219 3 15.4728 3.68489 15.6667 4.63636C15.7959 5.27068 16.3631 5.76086 17.022 5.76086C18.4027 5.82123 19.3044 5.99013 20.0248 6.46268C20.51 6.78104 20.9267 7.19014 21.251 7.6666C22 8.76721 22 10.2994 22 13.3636C22 16.4279 22 17.9601 21.251 19.0607C20.9267 19.5371 20.51 19.9462 20.0248 20.2646C18.9038 21 17.3433 21 14.2222 21Z"/><path d="M19 10H18"/></g></symbol><symbol id="i-watch" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><path d="M12 19C9.19108 19 7.78661 19 6.77772 18.3259C6.34096 18.034 5.96596 17.659 5.67412 17.2223C5 16.2134 5 14.8089 5 12C5 9.19108 5 7.78661 5.67412 6.77772C5.96596 6.34096 6.34096 5.96596 6.77772 5.67412C7.78661 5 9.19108 5 12 5C14.8089 5 16.2134 5 17.2223 5.67412C17.659 5.96596 18.034 6.34096 18.3259 6.77772C19 7.78661 19 9.19108 19 12C19 14.8089 19 16.2134 18.3259 17.2223C18.034 17.659 17.659 18.034 17.2223 18.3259C16.2134 19 14.8089 19 12 19Z"/><path strokeLinejoin="round" d="M12 8.99998V12.0769L14 14"/><path d="M7.23828 5.42371L7.30304 5.13228C7.63674 3.63065 7.80359 2.87983 8.35199 2.43992C8.9004 2 9.66953 2 11.2078 2H12.7904C14.3287 2 15.0978 2 15.6462 2.43992C16.1946 2.87983 16.3615 3.63065 16.6952 5.13228L16.7599 5.42366"/><path d="M7.23828 18.5763L7.30304 18.8677C7.63674 20.3694 7.80359 21.1202 8.35199 21.5601C8.9004 22 9.66953 22 11.2078 22H12.7904C14.3287 22 15.0978 22 15.6462 21.5601C16.1946 21.1202 16.3615 20.3694 16.6952 18.8677L16.7599 18.5763"/></g></symbol><symbol id="i-up" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M12 20L12 4M6 10L12 4L18 10"/></symbol><symbol id="i-round" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><circle cx="12" cy="12" r="10"/><path strokeLinejoin="round" d="M15.9775 8.71452L15.5355 8.2621C13.5829 6.26318 10.4171 6.26318 8.46447 8.2621C6.51184 10.261 6.51184 13.5019 8.46447 15.5008C10.4171 17.4997 13.5829 17.4997 15.5355 15.5008C16.671 14.3384 17.1462 12.7559 16.9611 11.242M15.9775 6V8.71452H13.3258"/></g></symbol><symbol id="i-flag" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5" d="M5 22V14M5 14V4M5 14L7.47067 13.5059C9.1212 13.1758 10.8321 13.3328 12.3949 13.958C14.0885 14.6354 15.9524 14.7619 17.722 14.3195L17.9364 14.2659C18.5615 14.1096 19 13.548 19 12.9037V5.53669C19 4.75613 18.2665 4.18339 17.5092 4.3727C15.878 4.78051 14.1597 4.66389 12.5986 4.03943L12.3949 3.95797C10.8321 3.33284 9.1212 3.17576 7.47067 3.50587L5 4M5 4V2"/></symbol><symbol id="i-check" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M5 13L9 17L19 7"/></symbol><symbol id="i-pin" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><path d="M13.4629 21.6744C12.5343 22.1085 11.4657 22.1085 10.5371 21.6744C6.55332 19.8124 4 14.6055 4 10.1433C4 5.64588 7.58172 2 12 2C16.4183 2 20 5.64588 20 10.1433C20 14.6055 17.4467 19.8124 13.4629 21.6744Z"/><circle cx="12" cy="10" r="3"/></g></symbol><symbol id="i-chev" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M19 9L12 15L5 9"/></symbol><symbol id="i-x" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"><path d="M19.0068 5L5.00684 19"/><path d="M19 19L5 5"/></g></symbol><symbol id="i-layers" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l9 5-9 5-9-5Z"/><path d="M3.5 12.5L12 17l8.5-4.5M3.5 17L12 21.5l8.5-4.5"/></g></symbol><symbol id="i-home" viewBox="0 0 24 24"><path d="M4 11l8-7 8 7v8a1.5 1.5 0 0 1-1.5 1.5H14v-6h-4v6H5.5A1.5 1.5 0 0 1 4 19Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></symbol><symbol id="i-sun" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M4.9 4.9l1.7 1.7M17.4 17.4l1.7 1.7M19.1 4.9l-1.7 1.7M6.6 17.4l-1.7 1.7"/></g></symbol><symbol id="i-moon" viewBox="0 0 24 24"><path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></symbol><symbol id="i-share" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8"><circle cx="6" cy="12" r="2.6"/><circle cx="18" cy="5.5" r="2.6"/><circle cx="18" cy="18.5" r="2.6"/><path d="M8.3 10.8l7.4-4M8.3 13.2l7.4 4"/></g></symbol><symbol id="i-search" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8"><circle cx="11" cy="11" r="7"/><path d="M20.5 20.5L16.7 16.7"/></g></symbol><symbol id="i-cloud" viewBox="0 0 24 24"><path d="M7 18.5H17a4.5 4.5 0 0 0 .9-8.86A6 6 0 0 0 6.2 11 3.9 3.9 0 0 0 7 18.5Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"/></symbol><symbol id="i-rain" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8"><path d="M7 15.5H17a4.5 4.5 0 0 0 .9-8.86A6 6 0 0 0 6.2 8 3.9 3.9 0 0 0 7 15.5Z" strokeLinejoin="round"/><path d="M9 18.5l-1 2.5M13 18.5l-1 2.5M17 18.5l-1 2.5"/></g></symbol><symbol id="i-user" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.2-4 4.2-6 8-6s6.8 2 8 6"/></g></symbol><symbol id="i-globe" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeWidth="1.7"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.7 2.6 4 5.6 4 9s-1.3 6.4-4 9c-2.7-2.6-4-5.6-4-9s1.3-6.4 4-9Z"/></g></symbol><symbol id="i-menu" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></g></symbol></defs></svg>
  );
}
const Icon = ({ n, rot }: { n: string; rot?: number }) => (
  <svg className="icSvg" viewBox="0 0 24 24" style={rot ? { transform: `rotate(${rot}deg)` } : undefined}>
    <use href={`#i-${n}`} />
  </svg>
);

const CARTO_URL = 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json';
const DARK_URL = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';
const SAT_STYLE: any = {
  version: 8,
  sources: {
    esri: {
      type: 'raster',
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      attribution: 'Esri, Maxar, Earthstar Geographics',
    },
  },
  layers: [{ id: 'sat', type: 'raster', source: 'esri' }],
};
const ALT_SLOTS = ['altroute', 'alt2', 'alt3'];
const ALT_LAYER_IDS = ['alt-casing', 'alt-line', 'alt2-casing', 'alt2-line', 'alt3-casing', 'alt3-line'];

type SuggState = { open: boolean; list: Place[]; loading: boolean; hl: number; msg: string };
const emptySugg = (): SuggState => ({ open: false, list: [], loading: false, hl: -1, msg: '' });

const LANG: Record<string, { hi: string; ready: string; plan: string; search: string; myLoc: string; from: string; to: string; chooseDest: string; change: string; whereTo: string; bike: string; car: string; walk: string; tapMode: string; locating: string; noLoc: string; directions: string; startBtn: string; shareBtn: string; currentLoc: string }> = {
  en: { hi: 'Hi', ready: 'Ready for your next ride?', plan: 'Plan a ride', search: 'Search here', myLoc: 'My location', from: 'From', to: 'To', chooseDest: 'Type destination in the search above', change: 'Change', whereTo: 'Where to? Type a destination above.', bike: 'Bike', car: 'Car', walk: 'Walk', tapMode: 'Tap a mode to see the route from A to B.', locating: 'Finding your location…', noLoc: 'Location unavailable', directions: 'Directions', startBtn: 'Start', shareBtn: 'Share', currentLoc: 'Current Location' },
  kn: { hi: 'ಹಾಯ್', ready: 'ನಿಮ್ಮ ಮುಂದಿನ ಸವಾರಿಗೆ ಸಿದ್ಧರಿದ್ದೀರಾ?', plan: 'ಪ್ರಯಾಣ ಯೋಜಿಸಿ', search: 'ಇಲ್ಲಿ ಹುಡುಕಿ', myLoc: 'ನನ್ನ ಸ್ಥಳ', from: 'ಇಂದ', to: 'ಗೆ', chooseDest: 'ಮೇಲಿನ ಹುಡುಕಾಟದಲ್ಲಿ ಗಮ್ಯಸ್ಥಾನ ನಮೂದಿಸಿ', change: 'ಬದಲಿಸಿ', whereTo: 'ಗೆಲ್ಲಿಗೆ? ಮೇಲೆ ಗಮ್ಯಸ್ಥಾನ ನಮೂದಿಸಿ.', bike: 'ಬೈಕ್', car: 'ಕಾರು', walk: 'ನಡಿಗೆ', tapMode: 'A ಯಿಂದ B ಗೆ ಮಾರ್ಗ ನೋಡಲು ಮೋಡ್ ಆಯ್ಕೆಮಾಡಿ.', locating: 'ನಿಮ್ಮ ಸ್ಥಳ ಹುಡುಕಲಾಗುತ್ತಿದೆ…', noLoc: 'ಸ್ಥಳ ಲಭ್ಯವಿಲ್ಲ', directions: 'ದಿಕ್ಕುಗಳು', startBtn: 'ಪ್ರಾರಂಭಿಸಿ', shareBtn: 'ಹಂಚಿಕೊಳ್ಳಿ', currentLoc: 'ಪ್ರಸ್ತುತ ಸ್ಥಳ' },
  hi: { hi: 'नमस्ते', ready: 'अपनी अगली सवारी के लिए तैयार हैं?', plan: 'सवारी की योजना बनाएं', search: 'यहाँ खोजें', myLoc: 'मेरा स्थान', from: 'से', to: 'तक', chooseDest: 'ऊपर खोज में गंतव्य लिखें', change: 'बदलें', whereTo: 'कहाँ जाएँ? ऊपर गंतव्य लिखें।', bike: 'बाइक', car: 'कार', walk: 'पैदल', tapMode: 'A से B का रास्ता देखने के लिए मोड चुनें।', locating: 'आपका स्थान ढूँढा जा रहा है…', noLoc: 'स्थान उपलब्ध नहीं', directions: 'दिशा-निर्देश', startBtn: 'शुरू करें', shareBtn: 'साझा करें', currentLoc: 'वर्तमान स्थान' },
};

export default function App() {
  /* ---------- UI state ---------- */
  const [mode, setMode] = useState('car');
  const [fromText, setFromText] = useState('');
  const [toText, setToText] = useState('');
  const [suggFrom, setSuggFrom] = useState<SuggState>(emptySugg);
  const [suggTo, setSuggTo] = useState<SuggState>(emptySugg);
  const [searchCollapsed, setSearchCollapsed] = useState(false);
  const [sheetCollapsed, setSheetCollapsed] = useState(true);
  const [routeDatas, setRouteDatas] = useState<RouteData[]>([]);
  const [primaryIdx, setPrimaryIdx] = useState(0);
  const [nav, setNav] = useState(false);
  const [demo, setDemo] = useState(false);
  const [ar, setAr] = useState(false);
  const [navInfo, setNavInfo] = useState<{ dist: string; instr: string; key: string; rot: number; type: string; mod: string; arrived: boolean } | null>(null);
  const [progressIdx, setProgressIdx] = useState(-1);
  const [speedKmh, setSpeedKmh] = useState(0);
  const [routeLoading, setRouteLoading] = useState(false);
  const [sat, setSat] = useState(false);
  const [pinMode, setPinMode] = useState(false);
  const [esp32On, setEsp32On] = useState<boolean>(() => { try { return localStorage.getItem('fsnav-esp32-on') === '1'; } catch { return false; } });
  const [esp32Host, setEsp32Host] = useState<string>(() => { try { return localStorage.getItem('fsnav-esp32-host') || 'esp32-nav.local'; } catch { return 'esp32-nav.local'; } });
  const [bleOn, setBleOn] = useState<boolean>(() => { try { return localStorage.getItem('fsnav-ble-on') === '1'; } catch { return false; } });
  const [bleStatus, setBleStatus] = useState<HudBleStatus>({ phase: 'off', message: '' });
  const [customStart, setCustomStart] = useState(false);
  const customStartRef = useRef(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pinLabel, setPinLabel] = useState('Move the map so the pin is on your spot…');
  const [poiCats, setPoiCats] = useState<Record<string, boolean>>({ fuel: true });
  const [poiMode, setPoiMode] = useState<'near' | 'route'>('near');
  const [savedHome, setSavedHome] = useState<PlacePoint | null>(() => {
    try { const h = JSON.parse(localStorage.getItem('fsnav-home') || 'null'); return h && h.lon != null ? h : null; } catch { return null; }
  });
  const [hasLoc, setHasLoc] = useState(false);
  const [selMode, setSelMode] = useState<'car' | 'bike' | 'foot'>('bike');
  const [locDenied, setLocDenied] = useState(false);
  const [installHint, setInstallHint] = useState<boolean>(() => {
    try {
      const standalone = window.matchMedia?.('(display-mode: standalone)').matches || (window.navigator as any).standalone === true;
      return !standalone && localStorage.getItem('fsnav-install-hint') !== '1';
    } catch { return false; }
  });
  const [riderName, setRiderName] = useState<string>(() => { try { return localStorage.getItem('fsnav-name') || 'Maxy'; } catch { return 'Maxy'; } });
  const [lang, setLang] = useState<string>(() => { try { return localStorage.getItem('fsnav-lang') || 'en'; } catch { return 'en'; } });
  const pickLang = (v: string) => { setLang(v); try { localStorage.setItem('fsnav-lang', v); } catch { /* ignore */ } };
  const tr = LANG[lang] || LANG.en;
  const [weather, setWeather] = useState<{ temp: number | null; code: number }>({ temp: null, code: 0 });
  const [myLabel, setMyLabel] = useState('');
  const [savedPins, setSavedPins] = useState<PlacePoint[]>(() => {
    try { const p = JSON.parse(localStorage.getItem('fsnav-pins') || '[]'); return Array.isArray(p) ? p.filter((x: any) => x && x.lon != null && x.lat != null) : []; } catch { return []; }
  });
  const [pointsDest, setPointsDest] = useState<PlacePoint | null>(null);
  const [modeOpts, setModeOpts] = useState<{ mode: 'car' | 'bike' | 'foot'; dur: number | null; dist: number | null; raw: any[] | null }[]>([]);
  const [pointsLoading, setPointsLoading] = useState(false);
  const pointsSeqRef = useRef(0);
  const [toastState, setToastState] = useState<{ msg: string; key: number }>({ msg: '', key: 0 });

  /* ---------- refs (imperative map world) ---------- */
  const mapDivRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const searchCardRef = useRef<HTMLDivElement>(null);
  const poiBarRef = useRef<HTMLDivElement>(null);
  const modeRowRef = useRef<HTMLDivElement>(null);
  const modePillRef = useRef<HTMLSpanElement>(null);
  const modeBtnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const fromInputRef = useRef<HTMLInputElement>(null);
  const toInputRef = useRef<HTMLInputElement>(null);
  const fromSuggRef = useRef<HTMLDivElement>(null);
  const toSuggRef = useRef<HTMLDivElement>(null);
  const compassRoseRef = useRef<HTMLDivElement>(null);
  const compassDegRef = useRef<HTMLDivElement>(null);
  const arVideoRef = useRef<HTMLVideoElement>(null);
  const toastTimer = useRef<any>(null);

  const R = useRef<any>({
    nav: false, demo: null as null | { dist: number; speed: number; timer: any },
    ar: false, pinMode: false, sat: false,
    route: null as RouteData | null, routeDatas: [] as RouteData[], rawRoutes: null as any[] | null, primary: 0,
    altMap: {} as Record<string, number>,
    myLoc: null as { lon: number; lat: number } | null,
    from: null as PlacePoint | null, to: null as PlacePoint | null,
    heading: 0, speedMs: 0, snappedIdx: 0, nextDist: 300, lastPos: null as any,
    wrongSince: 0, rerouteAt: 0, offSince: 0, poiCenter: null as any, poiAt: 0, poiLoading: false,
    watchId: null as any, wakeLock: null as any, vibIdx: -1, arrivedFlag: false,
    poiMarkers: [] as any[], dropMarker: null as any,
    markers: { a: null, b: null, me: null, meInner: null, turn: null, turnEl: null },
    lastSugg: {} as Record<string, { q: string; list: Place[] }>,
    poiCats: { fuel: true }, poiMode: 'near' as 'near' | 'route',
  });

  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const s = localStorage.getItem('fsnav-theme');
      if (s === 'light' || s === 'dark') return s;
    } catch { /* ignore */ }
    return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('fsnav-theme', theme); } catch { /* ignore */ }
    if (!R.current.sat) { try { mapRef.current?.setStyle(theme === 'light' ? CARTO_URL : DARK_URL); } catch { /* map not ready */ } }
  }, [theme]);

  const toast = useCallback((msg: string, ms = 3200) => {
    setToastState((t) => ({ msg, key: t.key + 1 }));
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastState((t) => ({ ...t, msg: '' })), ms);
  }, []);

  /* ---------- BikeNav BLE HUD (Bluetooth display) ---------- */
  const bleRef = useRef<HudBleController | null>(null);
  const bleOnRef = useRef(bleOn);
  bleOnRef.current = bleOn;
  const getBle = useCallback(() => {
    if (!bleRef.current) bleRef.current = new HudBleController();
    return bleRef.current;
  }, []);
  const bleLastToastRef = useRef(0);

  useEffect(() => {
    const c = getBle();
    c.onStatus = (status) => {
      setBleStatus(status);
      if (status.phase === 'error' || status.phase === 'disconnected') {
        // The display is not reachable: fall back to Off so the next launch does not
        // silently retry, and tell the rider what to do once.
        setBleOn(false);
        try { localStorage.setItem('fsnav-ble-on', '0'); } catch { /* ignore */ }
        const now = Date.now();
        if (now - bleLastToastRef.current > 4000) {
          bleLastToastRef.current = now;
          toast(status.message, 5200);
        }
      }
      if (status.phase === 'off') {
        setBleOn(false);
        try { localStorage.setItem('fsnav-ble-on', '0'); } catch { /* ignore */ }
      }
    };
    if (bleOnRef.current) {
      if (!bleAvailable()) {
        setBleStatus({ phase: 'error', message: 'Bluetooth is not available here. Use the MotoNav app or Chrome over HTTPS.' });
      } else if (c.canAutoConnect) {
        void c.connect();
      } else {
        setBleStatus({ phase: 'disconnected', message: 'Tap Bluetooth HUD to connect to BikeNav-HUD.' });
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible' && bleRef.current?.link.connected) bleRef.current.resync();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      c.onStatus = null;
      void c.disconnect();
      if (bleRef.current === c) bleRef.current = null;
    };
  }, [getBle, toast]);

  /* ---------- map layer helpers ---------- */
  const setLine = useCallback((id: string, coords: [number, number][] | null) => {
    const map = mapRef.current; if (!map) return;
    const src = map.getSource(id); if (!src) return;
    src.setData(coords && coords.length > 1
      ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } }] }
      : { type: 'FeatureCollection', features: [] });
  }, []);

  const restoreAltLines = useCallback(() => {
    R.current.altMap = {};
    const datas: RouteData[] = R.current.routeDatas;
    if (!datas?.length) { ALT_SLOTS.forEach((s) => setLine(s, [])); return; }
    let slot = 0;
    datas.forEach((d, idx) => {
      if (idx === R.current.primary || slot >= ALT_SLOTS.length) return;
      const srcId = ALT_SLOTS[slot];
      setLine(srcId, d.coords);
      R.current.altMap[srcId === 'altroute' ? 'alt-line' : `${srcId}-line`] = idx;
      slot++;
    });
    for (let k = slot; k < ALT_SLOTS.length; k++) setLine(ALT_SLOTS[k], []);
  }, [setLine]);

  const addLayers = useCallback((map: any) => {
    if (map.getSource('remain')) return;
    const firstSymbol = (map.getStyle().layers || []).find((l: any) => l.type === 'symbol')?.id;
    const empty = { type: 'FeatureCollection', features: [] };
    ['altroute', 'alt2', 'alt3', 'traveled', 'remain', 'nextseg', 'gpsacc'].forEach((id) => {
      if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: empty });
    });
    const line = (id: string, source: string, paint: any) => {
      if (!map.getLayer(id)) map.addLayer({ id, type: 'line', source, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint }, firstSymbol);
    };
    if (!map.getLayer('gpsacc-circle')) {
      map.addLayer({ id: 'gpsacc-circle', type: 'circle', source: 'gpsacc', layout: { visibility: 'none' },
        paint: { 'circle-color': '#ff9f1a', 'circle-opacity': 0.18, 'circle-radius': 40, 'circle-stroke-color': '#ff9f1a', 'circle-stroke-width': 1.5, 'circle-stroke-opacity': 0.7 } }, firstSymbol);
    }
    [['altroute', 'alt', '#7e97ad'], ['alt2', 'alt2', '#a78bca'], ['alt3', 'alt3', '#7fb069']].forEach(([srcId, prefix, color]) => {
      line(`${prefix}-casing`, srcId, { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5, 17, 11], 'line-opacity': 0.5 });
      line(`${prefix}-line`, srcId, { 'line-color': color, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3, 17, 7], 'line-dasharray': [1.4, 1.6], 'line-opacity': 0.55 });
    });
    line('traveled-line', 'traveled', { 'line-color': '#8fa8ba', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 8, 14, 16, 17.5, 24], 'line-opacity': 0.6 });
    line('remain-glow', 'remain', { 'line-color': '#12c8ec', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 16, 14, 26, 17.5, 38], 'line-opacity': 0.32, 'line-blur': 7 });
    line('remain-casing', 'remain', { 'line-color': '#083b4c', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 12, 14, 20, 17.5, 28] });
    line('remain-line', 'remain', { 'line-color': '#12c8ec', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 8, 14, 13, 17.5, 19] });
    line('nextseg-casing', 'nextseg', { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 14, 14, 24, 17.5, 32] });
    line('nextseg-line', 'nextseg', { 'line-color': '#ff8c1a', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 9, 14, 17, 17.5, 23] });
  }, []);

  const ensureLayers = useCallback(() => {
    const map = mapRef.current; if (!map) return;
    try {
      if (map.isStyleLoaded() && map.getStyle() && !map.getSource('remain')) {
        addLayers(map);
        if (R.current.route) { setLine('remain', R.current.route.coords); restoreAltLines(); }
      }
    } catch { /* style mid-load */ }
  }, [addLayers, restoreAltLines, setLine]);

  /* ---------- geolocation permission state (denied => iOS will not re-ask) ---------- */
  useEffect(() => {
    let alive = true;
    try {
      const perm: any = (navigator as any).permissions;
      if (perm?.query) {
        perm.query({ name: 'geolocation' }).then((st: any) => {
          if (!alive || !st) return;
          setLocDenied(st.state === 'denied');
          st.onchange = () => setLocDenied(st.state === 'denied');
        }).catch(() => undefined);
      }
    } catch { /* older Safari: watch error handler still sets it */ }
    return () => { alive = false; };
  }, []);

  /* ---------- greeting weather + my-place label ---------- */
  useEffect(() => {
    if (!hasLoc || !R.current.myLoc) return;
    let cancelled = false;
    const { lon, lat } = R.current.myLoc;
    reverseLabel(lon, lat).then((lbl) => { if (!cancelled && lbl) setMyLabel(lbl); }).catch(() => undefined);
    fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code`)
      .then((r) => r.json())
      .then((j) => { if (!cancelled && j && j.current) setWeather({ temp: Math.round(j.current.temperature_2m), code: j.current.weather_code || 0 }); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [hasLoc]);

  /* ---------- markers ---------- */
  const pinEl = (cls: string, txt: string) => {
    const d = document.createElement('div');
    d.className = `pinMark ${cls}`; d.textContent = txt; return d;
  };
  const setMarker = useCallback((which: 'a' | 'b', lngLat: [number, number], label: string) => {
    const map = mapRef.current; if (!map) return;
    const key = which === 'a' ? 'a' : 'b';
    if (R.current.markers[key]) R.current.markers[key].remove();
    R.current.markers[key] = new maplibregl.Marker({ element: pinEl(key, which.toUpperCase()) })
      .setLngLat(lngLat).setPopup(new maplibregl.Popup({ offset: 18 }).setText(label)).addTo(map);
  }, []);

  const ensureMeMarker = useCallback((lngLat: [number, number]) => {
    const map = mapRef.current; if (!map) return;
    const M = R.current.markers;
    if (M.me) { M.me.setLngLat(lngLat); return; }
    const el = document.createElement('div');
    el.className = 'userArrow';
    el.innerHTML = '<svg viewBox="0 0 48 48"><path d="M25 5 L41 39 L25 31.5 L9 39 Z" fill="#14181D" stroke="none" stroke-linejoin="round"/></svg>';
    M.meInner = el.firstElementChild;
    M.me = new maplibregl.Marker({ element: el }).setLngLat(lngLat).addTo(map);
  }, []);

  const rotateMeArrow = useCallback((headingDeg: number) => {
    const map = mapRef.current; const inner = R.current.markers.meInner;
    if (!map || !inner) return;
    const rot = (((headingDeg - map.getBearing()) % 360) + 540) % 360 - 180;
    (inner as HTMLElement).style.transform = `rotate(${rot.toFixed(1)}deg)`;
  }, []);

  const setTurnMarker = useCallback((loc: [number, number] | null, key?: string, rot?: number) => {
    const map = mapRef.current; if (!map) return;
    const M = R.current.markers;
    if (!loc) { if (M.turn) { M.turn.remove(); M.turn = null; } return; }
    if (!M.turn) {
      M.turnEl = document.createElement('div');
      M.turnEl.className = 'turnPin';
      M.turn = new maplibregl.Marker({ element: M.turnEl }).setLngLat(loc).addTo(map);
    } else {
      M.turn.setLngLat(loc);
    }
    M.turnEl.innerHTML = svgUseStr(key || 'up', rot || 0);
  }, []);

  /* ---------- projection / progress ---------- */
  type Proj = { s: number; idx: number; frac: number; pt: [number, number]; off: number };
  const projectAlong = useCallback((lon: number, lat: number): Proj | null => {
    const route = R.current.route; if (!route) return null;
    const { coords, pointCum } = route;
    let best: Proj = { s: 0, idx: 0, frac: 0, pt: coords[0], off: Infinity };
    const mx = 111320 * Math.cos((lat * Math.PI) / 180), my = 110540;
    for (let i = 0; i < coords.length - 1; i++) {
      const a = coords[i], b = coords[i + 1];
      const ax = a[0] * mx, ay = a[1] * my, bx = b[0] * mx, by = b[1] * my, px = lon * mx, py = lat * my;
      const dx = bx - ax, dy = by - ay;
      const L2 = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
      const ex = ax + t * dx, ey = ay + t * dy;
      const d = Math.hypot(px - ex, py - ey);
      if (d < best.off) {
        best = { s: pointCum[i] + (pointCum[i + 1] - pointCum[i]) * t, idx: i, frac: t, pt: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], off: d };
      }
    }
    return best;
  }, []);

  const segBearingAt = useCallback((p: Proj) => {
    const coords = R.current.route.coords;
    const i = Math.min(p.idx, coords.length - 2);
    return bearingDeg(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
  }, []);

  const setGpsAccuracy = useCallback((lon: number, lat: number, acc?: number | null) => {
    const map = mapRef.current; if (!map) return;
    const src = map.getSource('gpsacc'); if (!src) return;
    if (acc == null || isNaN(acc) || acc <= 25) {
      try { map.setLayoutProperty('gpsacc-circle', 'visibility', 'none'); } catch { /* noop */ }
      return;
    }
    src.setData({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [lon, lat] } }] });
    const z = map.getZoom();
    const mpp = (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (256 * Math.pow(2, z));
    const rPx = Math.max(12, Math.min(170, acc / (mpp || 1)));
    try {
      map.setPaintProperty('gpsacc-circle', 'circle-radius', rPx);
      map.setLayoutProperty('gpsacc-circle', 'visibility', 'visible');
    } catch { /* noop */ }
  }, []);

  /* Native bridge: when wrapped in Capacitor (iOS), post a local notification.
     iOS mirrors local notifications to BLE watches (ANCS) -> FS1 Pro shows it.
     On plain web this is a no-op. */
  async function notifyTurn(title: string, body: string) {
    try {
      const cap: any = (window as any).Capacitor;
      const LN = cap?.Plugins?.LocalNotifications;
      if (!LN?.schedule) return;
      await LN.schedule({
        notifications: [{
          id: Math.floor(Date.now() / 1000) % 2147483647,
          title,
          body,
          schedule: { at: new Date(Date.now() + 1000) },
        }],
      });
    } catch { /* web fallback: no-op */ }
  }

  const updateProgress = useCallback((lon: number, lat: number) => {
    const route = R.current.route as RouteData | null;
    if (!route) return null;
    const p = projectAlong(lon, lat); if (!p) return null;
    const s = p.s;
    const coords = route.coords;
    const traveled: [number, number][] = [p.pt];
    for (let i = p.idx; i >= 0; i--) traveled.push(coords[i]);
    traveled.reverse();
    const remain: [number, number][] = [p.pt];
    for (let i = p.idx + 1; i < coords.length; i++) remain.push(coords[i]);
    setLine('traveled', traveled);
    setLine('remain', remain);

    let idx = route.steps.length - 1;
    for (let i = 0; i < route.steps.length; i++) { if (route.steps[i].cum > s + 8) { idx = i; break; } }
    const nxt = route.steps[idx];
    const toGo = Math.max(0, nxt.cum - s);
    const remainingTotal = Math.max(0, route.totalGeom - s);
    R.current.nextDist = toGo;
    R.current.snappedIdx = p.idx;

    let toTurnIdx = coords.length - 1;
    for (let k = p.idx; k < route.pointCum.length; k++) { if (route.pointCum[k] >= nxt.cum) { toTurnIdx = k; break; } }
    const seg: [number, number][] = [p.pt];
    for (let si = p.idx + 1; si <= toTurnIdx; si++) seg.push(coords[si]);
    if (nxt.loc && (seg.length < 2 || hav(seg[seg.length - 1][0], seg[seg.length - 1][1], nxt.loc[0], nxt.loc[1]) > 3)) seg.push(nxt.loc);
    setLine('nextseg', R.current.nav ? seg : []);

    if (R.current.nav && nxt.loc && nxt.type !== 'arrive') setTurnMarker(nxt.loc, nxt.key, nxt.rot);
    else setTurnMarker(null);

    setProgressIdx((prev) => (prev === idx ? prev : idx));
    // Watch turn alerts: max 2 per maneuver (far + near), plain text only.
    // Engine lives on R so it survives re-renders; reset on reroute/nav start
    // by clearing R.current._turnAlerts (see README in turn-alerts patch).
    if (R.current.nav) {
      if (!R.current._turnAlerts) R.current._turnAlerts = new TurnAlertEngine();
      const alert = R.current._turnAlerts.update({
        stepIndex: idx,
        type: nxt.type,
        mod: nxt.mod,
        text: nxt.text,
        distanceToTurnM: toGo,
        speedKmh: (R.current.speedMs || 0) * 3.6,
        prevStepGapM: idx > 0 ? nxt.cum - route.steps[idx - 1].cum : undefined,
      });
      if (alert) void notifyTurn(alert.title, alert.body);
    }
    const isArrive = idx === route.steps.length - 1 && nxt.type === 'arrive';
    // Finish near the destination pin as well: GPS drift or stopping at the gate
    // a few metres short of the pin must not leave the ride stuck on
    // "Keep left · 70 m left" forever.
    const destPt = R.current.to;
    const dDest = destPt ? hav(lon, lat, destPt.lon, destPt.lat) : Infinity;
    const arrivedNow = (isArrive && remainingTotal < 30) ||
      (dDest < 35) ||
      (dDest < 75 && remainingTotal < 120);
    if (arrivedNow) {
      setNavInfo({ dist: 'Arrived', instr: 'Ride complete', key: 'check', rot: 0, type: 'arrive', mod: '', arrived: true });
      if (!R.current.arrivedFlag) {
        R.current.arrivedFlag = true;
        toast('🏁 You have arrived — ride complete');
        if (navigator.vibrate) navigator.vibrate([150, 80, 150, 80, 250]);
        stopDemoRef.current?.();
        // Let the completion be visible for a moment, then leave navigation
        // automatically instead of waiting for a manual Stop tap.
        setTimeout(() => { if (R.current.arrivedFlag) endNavRef.current?.(); }, 4000);
      }
    } else {
      R.current.arrivedFlag = false;
      setNavInfo({
        dist: isArrive ? fmtDist(toGo) : fmtDist(toGo),
        instr: `${nxt.text} · ${fmtDist(remainingTotal)} left`,
        key: nxt.key, rot: nxt.rot, type: nxt.type, mod: nxt.mod, arrived: false,
      });
    }
    if (navigator.vibrate && toGo < 45 && toGo > 0 && R.current.vibIdx !== idx) {
      R.current.vibIdx = idx;
      navigator.vibrate([120, 60, 120]);
    }
    return p;
  }, [projectAlong, setLine, setTurnMarker, toast]);

  const navCamera = useCallback((lon: number, lat: number, heading: number) => {
    const map = mapRef.current; if (!map) return;
    const target = heading != null && !isNaN(heading) ? heading : map.getBearing();
    const smooth = shortestLerp(map.getBearing(), target, 0.45);
    const nd = R.current.nextDist ?? 300;
    const tz = nd < 80 ? 17.8 : nd < 250 ? 17.3 : nd < 600 ? 16.8 : 16.0;
    const cam: any = { center: [lon, lat], bearing: smooth, pitch: 62, zoom: tz, padding: { top: 200, bottom: 40, left: 0, right: 0 } };
    if (map.getPitch() < 55) map.jumpTo(cam);
    else { cam.duration = 650; cam.essential = true; map.easeTo(cam); }
    rotateMeArrow(target);
    if (compassRoseRef.current) compassRoseRef.current.style.transform = `rotate(${-smooth}deg)`;
    if (compassDegRef.current) compassDegRef.current.textContent = `${Math.round(((smooth % 360) + 360) % 360)}°`;
  }, [rotateMeArrow]);

  const rerouteNow = useCallback((reason: string, force = false) => {
    if (R.current.demo) { toast('Stop the demo drive first.'); return; }
    if (!R.current.myLoc) { toast('No GPS fix yet — tap the locate button.'); return; }
    if (!R.current.to) { toast('No destination set.'); return; }
    const now = Date.now();
    if (!force && R.current.rerouteAt && now - R.current.rerouteAt < 12000) return;
    R.current.rerouteAt = now;
    R.current.wrongSince = 0;
    const a: PlacePoint = { lon: R.current.myLoc.lon, lat: R.current.myLoc.lat, label: 'My location', title: 'My location', lockToGps: true };
    R.current.from = a;
    setFromText('My location');
    toast(`↻ Re-routing (${reason})…`);
    fetchRoutes(modeRef.current, a, R.current.to)
      .then((routes) => {
        let pick = 0;
        routes.forEach((r: any, i: number) => { if (r.distance < routes[pick].distance) pick = i; });
        apiRef.current.showRoute(routes, pick);
        toast(`↻ Re-routed (${reason}) · ${fmtDist(routes[pick].distance)} · ${fmtDur(routes[pick].duration)}`);
      })
      .catch(() => toast('Re-route failed — check connection.'));
  }, [toast]);

  const onUserPos = useCallback((lon: number, lat: number, heading?: number | null, speedMs?: number | null, accuracy?: number | null) => {
    R.current.myLoc = { lon, lat };
    setHasLoc(true);
    setLocDenied(false);
    const labeledAt = R.current._labelAt as { lon: number; lat: number; t: number } | undefined;
    if (!R.current.demo && (!labeledAt || (Date.now() - labeledAt.t > 60000 && hav(labeledAt.lon, labeledAt.lat, lon, lat) > 800))) {
      R.current._labelAt = { lon, lat, t: Date.now() };
      reverseLabel(lon, lat).then((lbl) => { if (lbl && !R.current.demo) setMyLabel(lbl); }).catch(() => undefined);
    }
    const speedOk = speedMs != null && !isNaN(speedMs);
    if (speedOk) R.current.speedMs = speedMs as number;
    setSpeedKmh(Math.round((R.current.speedMs || 0) * 3.6));
    setGpsAccuracy(lon, lat, accuracy);
    if (accuracy != null && !isNaN(accuracy) && accuracy > 65 && R.current.nav && !R.current.accWarned) {
      R.current.accWarned = true;
      toast(`GPS accuracy ±${Math.round(accuracy)} m — go outdoors for an accurate fix.`, 5200);
    }
    let useHeading: number | null = heading != null && !isNaN(heading) ? heading : null;
    const reliable = !!R.current.demo || (speedOk && (speedMs as number) >= 1.2);
    let dispLon = lon, dispLat = lat;
    let snapped: Proj | null = null;
    let routeBearing = 0;
    if (R.current.route) {
      snapped = projectAlong(lon, lat);
      if (snapped) {
        routeBearing = segBearingAt(snapped);
        if (!reliable || useHeading == null) useHeading = routeBearing;
        if (R.current.nav && snapped.off < 75) { dispLon = snapped.pt[0]; dispLat = snapped.pt[1]; }
      }
    }
    if (useHeading != null && !isNaN(useHeading)) R.current.heading = useHeading;
    bleRef.current?.onFix({
      latitude: lat, longitude: lon, heading: R.current.heading,
      speed: speedMs ?? null, accuracy: accuracy ?? null,
    });
    ensureMeMarker([dispLon, dispLat]);
    rotateMeArrow(R.current.heading);
    if (!R.current.initialCentered && !R.current.route) {
      R.current.initialCentered = true;
      mapRef.current?.flyTo({ center: [lon, lat], zoom: 16, duration: 1200 });
    }
    if (R.current.from?.lockToGps) { R.current.from.lon = lon; R.current.from.lat = lat; }
    if (R.current.nav) {
      if (!R.current.ar) navCamera(dispLon, dispLat, R.current.heading);
      updateProgress(lon, lat);
      const moving = speedOk && (speedMs as number) > 3;
      if (snapped && !R.current.demo && heading != null && !isNaN(heading) && moving) {
        const diff = Math.abs((((heading - routeBearing + 540) % 360) - 180));
        if (diff > 120) {
          if (!R.current.wrongSince) R.current.wrongSince = Date.now();
          else if (Date.now() - R.current.wrongSince > 6000) rerouteNow('wrong direction');
        } else R.current.wrongSince = 0;
      } else {
        R.current.wrongSince = 0;
      }
      if (snapped && !R.current.demo && R.current.to) {
        // Off-route: a hard offset re-routes at once; a parallel road (taking a
        // service road beside a highway) drifts 30 m+ from the line, so give it
        // a few seconds of sustained offset while moving before re-routing.
        if (snapped.off > 85 && speedOk && (speedMs as number) > 2) {
          rerouteNow('off route');
        } else if (snapped.off > 30 && speedOk && (speedMs as number) > 2) {
          if (!R.current.offSince) R.current.offSince = Date.now();
          else if (Date.now() - R.current.offSince > 6000) { rerouteNow('off route'); R.current.offSince = 0; }
        } else {
          R.current.offSince = 0;
        }
      }
      if (R.current.poiMode === 'near' && R.current.poiCenter
        && Object.values(R.current.poiCats).some(Boolean)
        && hav(R.current.poiCenter.lon, R.current.poiCenter.lat, lon, lat) > 700
        && Date.now() - (R.current._poiAt || 0) > 20000) {
        R.current._poiAt = Date.now();
        apiRef.current.fetchPois?.();
      }
    }
  }, [projectAlong, segBearingAt, ensureMeMarker, rotateMeArrow, navCamera, updateProgress, rerouteNow, setGpsAccuracy, toast]);

  const modeRef = useRef(mode);
  modeRef.current = mode;
  const navRef = useRef(nav);
  navRef.current = nav;
  const demoRef = useRef(demo);
  demoRef.current = demo;
  const stopDemoRef = useRef<(() => void) | null>(null);
  const endNavRef = useRef<(() => void) | null>(null);
  const apiRef = useRef<any>({});

  /* ---------- route display ---------- */
  const showRoute = useCallback((rawRoutes: any[], pickIdx = 0) => {
    const map = mapRef.current; if (!map) return;
    const pick = Math.min(pickIdx, rawRoutes.length - 1);
    const datas = rawRoutes.map((r) => buildRouteData(r));
    R.current.rawRoutes = rawRoutes;
    R.current.routeDatas = datas;
    R.current.primary = pick;
    const best = datas[pick];
    R.current.route = best;
    R.current.snappedIdx = 0;
    R.current.vibIdx = -1;
    R.current.arrivedFlag = false;
    R.current.offSince = 0;
    setRouteDatas(datas);
    setPrimaryIdx(pick);
    setProgressIdx(-1);
    setNavInfo(null);
    setLine('remain', best.coords);
    setLine('traveled', []);
    setLine('nextseg', []);
    restoreAltLines();
    bleRef.current?.setRoute(best, R.current.to ? {
      lat: R.current.to.lat, lon: R.current.to.lon, name: R.current.to.title || R.current.to.label || 'Destination',
    } : null);
    setSearchCollapsed(true);
    setSheetCollapsed(true);
    document.body.classList.add('has-route');
    if (R.current.nav) {
      const lp = R.current.myLoc || { lon: best.coords[0][0], lat: best.coords[0][1] };
      navCamera(lp.lon, lp.lat, R.current.heading);
    } else {
      const b = new maplibregl.LngLatBounds(best.coords[0] as any, best.coords[0] as any);
      best.coords.forEach((c) => b.extend(c as any));
      map.fitBounds(b, { padding: { top: 300, bottom: 230, left: 36, right: 36 }, duration: 700 } as any);
    }
    setTimeout(updatePoiTopSafe, 420);
    toast(`Route ready: ${fmtDist(best.distance)} · ${fmtDur(best.duration)}`);
  }, [navCamera, restoreAltLines, setLine, toast]);

  function updatePoiTopSafe() { apiRef.current.updatePoiTop?.(); }

  /* ---------- routing ---------- */
  const doRoute = useCallback(async () => {
    setSuggFrom(emptySugg()); setSuggTo(emptySugg());
    const map = mapRef.current; if (!map) return;
    // resolve FROM
    let a: PlacePoint | null = null;
    const fromTyped = fromTextRef.current.trim();
    if (customStartRef.current && fromTyped && fromTyped !== 'My location' && (!R.current.from || fromTyped !== R.current.from.title)) {
      const list = await searchPlacesP(fromTyped, R.current.myLoc, R.current.savedHome || savedHomeRef.current).catch(() => []);
      if (list.length) {
        const p = list[0];
        a = { lon: p.lon, lat: p.lat, label: p.label, title: p.title, lockToGps: false };
        R.current.from = a;
        setFromText(p.title);
      } else {
        toast('No match for start place — using your location instead.');
      }
    }
    if (!a) {
      if (R.current.from && !R.current.from.lockToGps) a = R.current.from;
      else if (R.current.myLoc) {
        a = { lon: R.current.myLoc.lon, lat: R.current.myLoc.lat, label: 'My location', title: 'My location', lockToGps: true };
        R.current.from = a;
        setFromText('My location');
      } else {
        const fix = await new Promise<PlacePoint | null>((resolve) => {
          if (!navigator.geolocation) { resolve(null); return; }
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              const p = { lon: pos.coords.longitude, lat: pos.coords.latitude, label: 'My location', title: 'My location', lockToGps: true };
              R.current.myLoc = { lon: p.lon, lat: p.lat };
              R.current.from = p;
              setFromText('My location');
              onUserPos(p.lon, p.lat, pos.coords.heading, pos.coords.speed, pos.coords.accuracy);
              resolve(p);
            },
            () => resolve(null),
            { enableHighAccuracy: true, timeout: 15000 },
          );
        });
        if (!fix) { toast('Location blocked — tap the locate button and allow location, or type a start place.'); return; }
        a = fix;
      }
    }
    // resolve TO
    let b: PlacePoint | null = R.current.to;
    if (!b) {
      const txt = toTextRef.current.trim();
      if (txt.length < 2) { toast('Where to? Type a destination above.'); toInputRef.current?.focus(); return; }
      toast(`Finding “${txt}”…`);
      const list = await searchPlacesP(txt, R.current.myLoc, R.current.savedHome || savedHomeRef.current).catch(() => []);
      if (!list.length) { toast(`No match for “${txt}”. Try a nearby town name, e.g. Shivamogga.`); return; }
      const p = list[0];
      b = { lon: p.lon, lat: p.lat, label: p.label, title: p.title };
      R.current.to = b;
      setToText(p.title);
    }
    setMarker('a', [a.lon, a.lat], a.label || 'Start');
    setMarker('b', [b.lon, b.lat], b.label || 'Destination');
    setRouteLoading(true);
    try {
      const routes = await fetchRoutes(modeRef.current, a, b);
      showRoute(routes, 0);
    } catch {
      try {
        const routes = await fetchRoutes('car', a, b);
        toast('Selected mode unavailable — showing driving route.');
        showRoute(routes, 0);
      } catch {
        toast('Could not get a route. Check connection / destination spelling.');
      }
    } finally {
      setRouteLoading(false);
    }
  }, [onUserPos, setMarker, showRoute, toast]);

  const fromTextRef = useRef(fromText); fromTextRef.current = fromText;
  const toTextRef = useRef(toText); toTextRef.current = toText;
  const savedHomeRef = useRef(savedHome); savedHomeRef.current = savedHome;
  /* ---------- A/B points stage (no route line until a mode is tapped) ---------- */
  const ensureFix = useCallback(async (): Promise<boolean> => {
    if (R.current.myLoc) return true;
    if (!navigator.geolocation) return false;
    try { apiRef.current.startGps?.(); } catch { /* noop */ }
    const tryOnce = (opts: PositionOptions) => new Promise<boolean>((res) => {
      try {
        navigator.geolocation.getCurrentPosition(
          (pos) => { onUserPos(pos.coords.longitude, pos.coords.latitude, pos.coords.heading, pos.coords.speed, pos.coords.accuracy); res(true); },
          () => res(false),
          opts,
        );
      } catch { res(false); }
    });
    if (await tryOnce({ enableHighAccuracy: false, maximumAge: 60000, timeout: 6000 })) return true;
    if (R.current.myLoc) return true;
    return tryOnce({ enableHighAccuracy: true, maximumAge: 0, timeout: 12000 });
  }, [onUserPos]);

  const resolveA = useCallback((): PlacePoint | null => {
    if (customStartRef.current && R.current.from && !R.current.from.lockToGps) return R.current.from;
    if (R.current.myLoc) return { lon: R.current.myLoc.lon, lat: R.current.myLoc.lat, label: 'My location', title: 'My location', lockToGps: true };
    return null;
  }, []);

  const enterPoints = useCallback(async (b: PlacePoint) => {
    const seq = ++pointsSeqRef.current;
    R.current.to = b;
    setPointsDest(b);
    setToText(b.title);
    toInputRef.current?.blur();
    setMarker('b', [b.lon, b.lat], b.label);
    R.current.route = null; R.current.rawRoutes = null; R.current.routeDatas = [];
    setRouteDatas([]); setPrimaryIdx(0); setNavInfo(null);
    setLine('remain', []); setLine('traveled', []); setLine('nextseg', []);
    restoreAltLines();
    bleRef.current?.clearRoute();
    setPointsLoading(true);
    setModeOpts((['bike', 'car', 'foot'] as const).map((m) => ({ mode: m, dur: null, dist: null, raw: null })));
    let a = resolveA();
    if (!a) { await ensureFix(); a = resolveA(); }
    if (pointsSeqRef.current !== seq) return;
    if (!a) {
      setModeOpts([]); setPointsLoading(false);
      toast('Location not found yet — go near a window or outdoors, tap locate, then pick again.');
      return;
    }
    if (a.lockToGps) { R.current.from = a; setFromText('My location'); }
    else setMarker('a', [a.lon, a.lat], a.label);
    setMarker('b', [b.lon, b.lat], b.label);
    const map = mapRef.current;
    if (map) {
      const bounds = new maplibregl.LngLatBounds([a.lon, a.lat] as any, [a.lon, a.lat] as any);
      bounds.extend([b.lon, b.lat] as any);
      try { map.fitBounds(bounds, { padding: { top: 170, bottom: 430, left: 48, right: 48 }, duration: 700 } as any); } catch { /* noop */ }
    }
    setPointsLoading(true);
    setModeOpts((['bike', 'car', 'foot'] as const).map((m) => ({ mode: m, dur: null, dist: null, raw: null })));
    const modes = ['bike', 'car', 'foot'] as const;
    const results = await Promise.allSettled(modes.map((m) => fetchRoutes(m, a, b)));
    if (pointsSeqRef.current !== seq) return;
    setModeOpts(modes.map((m, i) => {
      const res = results[i];
      if (res.status !== 'fulfilled' || !res.value?.length) return { mode: m, dur: null, dist: null, raw: null };
      const rd = buildRouteData(res.value[0]);
      return { mode: m, dur: rd.duration, dist: rd.distance, raw: res.value };
    }));
    setPointsLoading(false);
  }, [ensureFix, resolveA, restoreAltLines, setLine, setMarker, toast]);

  /* GPS arrived while the points sheet is open: fill in the mode times automatically */
  useEffect(() => {
    if (hasLoc && pointsDest && modeOpts.length === 0 && !pointsLoading) enterPoints(pointsDest);
  }, [hasLoc, pointsDest, modeOpts.length, pointsLoading, enterPoints]);

  const clearDest = useCallback(() => {
    pointsSeqRef.current++;
    setPointsDest(null); setModeOpts([]); setPointsLoading(false);
    R.current.to = null;
    setToText(''); setSuggTo(emptySugg());
    if (R.current.markers.b) { R.current.markers.b.remove(); R.current.markers.b = null; }
  }, []);

  const selectModeOpt = useCallback((opt: { mode: 'car' | 'bike' | 'foot'; raw: any[] | null }) => {
    if (!opt.raw) { toast('No route for this mode — try another.'); return; }
    const a = R.current.from;
    if (a) setMarker('a', [a.lon, a.lat], a.label || a.title);
    setMode(opt.mode); modeRef.current = opt.mode;
    pointsSeqRef.current++;
    setPointsDest(null); setModeOpts([]); setPointsLoading(false);
    showRoute(opt.raw, 0);
  }, [setMarker, showRoute, toast]);

  const planRide = useCallback(async () => {
    if (R.current.to) { enterPoints(R.current.to); return; }
    const txt = toTextRef.current.trim();
    if (txt.length >= 2) {
      toast(`Finding “${txt}”…`);
      const list = await searchPlacesP(txt, R.current.myLoc, savedHomeRef.current).catch(() => []);
      if (!list.length) { toast(`No match for “${txt}”. Try a nearby town name, e.g. Shivamogga.`); return; }
      const p = list[0];
      enterPoints({ lon: p.lon, lat: p.lat, label: p.label, title: p.title });
      return;
    }
    toInputRef.current?.focus();
    toast(tr.whereTo);
  }, [enterPoints, toast, tr]);

  const shareRoute = useCallback(async () => {
    const a = R.current.from, b = R.current.to, r = R.current.route;
    const text = r && b
      ? `${(a && (a.title || a.label)) || 'My location'} → ${b.title || b.label} · ${fmtDist(r.distance)} · ${fmtDur(r.duration)} · arrives ${arrivalTime(r.duration)}`
      : 'MotoNav route';
    const url = window.location.href;
    try {
      if ((navigator as any).share) { await (navigator as any).share({ title: 'MotoNav route', text, url }); return; }
    } catch (e: any) { if (e && e.name === 'AbortError') return; }
    try {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      toast('Route copied — paste anywhere to share');
    } catch { toast(text); }
  }, [toast]);


  /* ---------- GPS ---------- */
  const startGps = useCallback(() => {
    if (R.current.watchId != null) return;
    if (!navigator.geolocation) return;
    R.current.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (R.current.demo) return;
        const lat = pos.coords.latitude, lon = pos.coords.longitude;
        let heading = pos.coords.heading;
        if ((heading == null || isNaN(heading)) && R.current.lastPos) {
          if (hav(R.current.lastPos.lon, R.current.lastPos.lat, lon, lat) > 6) {
            heading = bearingDeg(R.current.lastPos.lon, R.current.lastPos.lat, lon, lat);
          }
        }
        R.current.lastPos = { lon, lat };
        onUserPos(lon, lat, heading, pos.coords.speed, pos.coords.accuracy);
      },
      (err) => {
        if (err && err.code === 3) {
          if (!R.current.myLoc && R.current.watchId != null) {
            try { navigator.geolocation.clearWatch(R.current.watchId); } catch { /* noop */ }
            R.current.watchId = null;
            setTimeout(() => { try { apiRef.current.startGps?.(); } catch { /* noop */ } }, 1500);
          }
          return;
        }
        try { if (R.current.watchId != null) navigator.geolocation.clearWatch(R.current.watchId); } catch { /* noop */ }
        R.current.watchId = null;
        setLocDenied(true);
        toast('Location denied for this site — see the message on the Hi Maxy card.');
      },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 },
    );
  }, [onUserPos, toast]);

  const locate = useCallback(() => {
    const flyToMe = (lon: number, lat: number) => {
      setMarker('a', [lon, lat], 'My location');
      const map = mapRef.current;
      if (map) map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 15), duration: 1200 });
    };
    if (R.current.myLoc) {
      startGps();
      flyToMe(R.current.myLoc.lon, R.current.myLoc.lat);
      toast('You are here. Now type destination B.');
      return;
    }
    if (!navigator.geolocation) return;
    if (R.current.watchId != null) {
      // A watch request is already pending. A second parallel request can race
      // the iOS permission prompt and record a denial, so just wait for the watch.
      toast('Finding your location…');
      return;
    }
    // No request made yet: this tap is the single request — best chance for iOS to show its prompt.
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude, lon = pos.coords.longitude;
        R.current.lastPos = { lon, lat };
        const p: PlacePoint = { lon, lat, label: 'My location', title: 'My location', lockToGps: true };
        R.current.from = p;
        setFromText('My location');
        setLocDenied(false);
        onUserPos(lon, lat, pos.coords.heading, pos.coords.speed, pos.coords.accuracy);
        flyToMe(lon, lat);
        startGps();
      },
      (err) => {
        if (err && err.code === 1) {
          setLocDenied(true);
          toast('Location denied for this site — see the Hi Maxy card.');
          return;
        }
        if (err && err.code === 3) toast('Still finding GPS… move outdoors or near a window, then tap again.');
        startGps();
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    );
  }, [onUserPos, setMarker, startGps, toast]);

  /* ---------- POIs ---------- */
  const fetchPois = useCallback(async () => {
    const map = mapRef.current; if (!map || R.current.poiLoading) return;
    let vb: string | null = null;
    if (R.current.poiMode === 'route' && R.current.route) {
      const route = R.current.route;
      const start = R.current.snappedIdx || 0;
      let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity, cut = 0;
      for (let i = start; i < route.coords.length; i++) {
        const c = route.coords[i];
        minLon = Math.min(minLon, c[0]); maxLon = Math.max(maxLon, c[0]);
        minLat = Math.min(minLat, c[1]); maxLat = Math.max(maxLat, c[1]);
        if (route.pointCum[i] - route.pointCum[start] >= 15000) { cut = i; break; }
      }
      if (!cut) { const n = route.coords.length - 1; minLon = route.coords[n][0]; maxLon = minLon; minLat = route.coords[n][1]; maxLat = minLat; }
      const pad = 0.012;
      vb = `${minLon - pad},${maxLat + pad},${maxLon + pad},${minLat - pad}`;
    } else if (R.current.myLoc) {
      const { lon, lat } = R.current.myLoc;
      const dLa = 0.028, dLo = 0.028 / Math.max(0.35, Math.cos((lat * Math.PI) / 180));
      vb = `${lon - dLo},${lat + dLa},${lon + dLo},${lat - dLa}`;
    }
    if (!vb) { toast(R.current.poiMode === 'route' ? 'Show a route first, then tap a place chip.' : 'Tap the locate button first.'); return; }
    const cats = Object.keys(R.current.poiCats).filter((k) => R.current.poiCats[k]);
    if (!cats.length) { R.current.poiMarkers.forEach((m: any) => m.remove()); R.current.poiMarkers = []; return; }
    R.current.poiLoading = true;
    R.current.poiCenter = R.current.myLoc ? { ...R.current.myLoc } : null;
    R.current._poiAt = Date.now();
    toast(`Finding ${cats.map((k) => POI_DEFS[k].label.toLowerCase()).join(' + ')} nearby…`);
    const results: Poi[] = [];
    const seen = new Set<string>();
    for (const cat of cats) {
      const found = await poiSearch(cat, vb);
      found.forEach((f) => {
        const key = `${Math.round(f.lat * 10000)},${Math.round(f.lon * 10000)}`;
        if (seen.has(key)) return; seen.add(key); results.push(f);
      });
    }
    R.current.poiLoading = false;
    R.current.poiMarkers.forEach((m: any) => m.remove());
    R.current.poiMarkers = [];
    const center = R.current.poiCenter || R.current.myLoc;
    const sorted = center
      ? results.slice().sort((a2, b2) => hav(center.lon, center.lat, a2.lon, a2.lat) - hav(center.lon, center.lat, b2.lon, b2.lat))
      : results;
    sorted.slice(0, 15).forEach((poi) => {
      const el = document.createElement('div');
      el.className = 'poiPin';
      el.innerHTML = `<svg viewBox="0 0 24 24"><use href="#i-${poi.icon}"/></svg>`;
      const mk = new maplibregl.Marker({ element: el }).setLngLat([poi.lon, poi.lat]).addTo(map);
      el.addEventListener('click', () => {
        const wrap = document.createElement('div');
        const b = document.createElement('b'); b.textContent = poi.name;
        const s = document.createElement('small'); s.textContent = poi.kind; s.style.cssText = 'display:block;color:#8ea3b8;margin-top:2px';
        const go = document.createElement('button'); go.className = 'poiGo'; go.type = 'button'; go.textContent = '↻ Route here';
        wrap.append(b, s, go);
        const pop = new maplibregl.Popup({ offset: 16 }).setLngLat([poi.lon, poi.lat]).setDOMContent(wrap).addTo(map);
        go.addEventListener('click', () => {
          const dest: PlacePoint = { lon: poi.lon, lat: poi.lat, label: poi.name, title: poi.name };
          R.current.to = dest;
          setToText(poi.name);
          setMarker('b', [poi.lon, poi.lat], poi.name);
          pop.remove();
          doRouteRef.current?.();
        });
      });
      R.current.poiMarkers.push(mk);
    });
    toast(results.length ? `${results.length} place${results.length === 1 ? '' : 's'} found — tap a pin for directions` : 'No places found in this area');
  }, [setMarker, toast]);

  const doRouteRef = useRef(doRoute);
  doRouteRef.current = doRoute;

  /* ---------- pin picker / saved home ---------- */
  const pinPlaceRef = useRef<PlacePoint | null>(null);
  const applyPinMode = useCallback((on: boolean) => {
    R.current.pinMode = on;
    setPinMode(on);
    if (on) {
      const c = mapRef.current?.getCenter();
      if (c) {
        pinPlaceRef.current = { lon: c.lng, lat: c.lat, label: 'Dropped pin', title: 'Dropped pin' };
        setPinLabel('Locating…');
        reverseLabel(c.lng, c.lat).then((lbl) => {
          pinPlaceRef.current = { lon: c.lng, lat: c.lat, label: lbl, title: lbl.split(',')[0] };
          setPinLabel(lbl);
        });
      }
      toast('Move the map so the pin is on your spot');
    }
  }, [toast]);

  const saveHome = useCallback((lon: number, lat: number, label: string) => {
    const home: PlacePoint = { lon, lat, label, title: 'Home' };
    R.current.savedHome = home;
    setSavedHome(home);
    try { localStorage.setItem('fsnav-home', JSON.stringify(home)); } catch { /* private mode */ }
    toast('Home saved — search "home" anytime');
  }, [toast]);

  const routeToHome = useCallback(() => {
    if (!savedHome) return;
    const dest: PlacePoint = { lon: savedHome.lon, lat: savedHome.lat, label: savedHome.label, title: 'Home' };
    R.current.to = dest;
    setToText('Home');
    setMarker('b', [dest.lon, dest.lat], dest.label);
    doRouteRef.current?.();
  }, [savedHome, setMarker]);

  const savePin = useCallback((lon: number, lat: number, label: string) => {
    const pin: PlacePoint = { lon, lat, label, title: (label || 'Saved pin').split(',')[0] };
    setSavedPins((prev) => {
      const next = [pin, ...prev.filter((p) => Math.abs(p.lon - lon) > 1e-6 || Math.abs(p.lat - lat) > 1e-6)].slice(0, 8);
      try { localStorage.setItem('fsnav-pins', JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
    toast('Pin saved');
  }, [toast]);

  const routeToPin = useCallback((p: PlacePoint) => {
    R.current.to = { lon: p.lon, lat: p.lat, label: p.label, title: p.title };
    setToText(p.title);
    setMarker('b', [p.lon, p.lat], p.label);
    doRouteRef.current?.();
  }, [setMarker]);

  /* ---------- demo drive ---------- */
  const posAlongRoute = useCallback((distM: number) => {
    const route = R.current.route as RouteData;
    const pc = route.pointCum, coords = route.coords;
    if (distM <= 0) return { pt: coords[0], heading: bearingDeg(coords[0][0], coords[0][1], coords[1][0], coords[1][1]) };
    if (distM >= pc[pc.length - 1]) {
      const n = coords.length;
      return { pt: coords[n - 1], heading: bearingDeg(coords[n - 2][0], coords[n - 2][1], coords[n - 1][0], coords[n - 1][1]) };
    }
    let lo = 0, hi = pc.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pc[mid] < distM) lo = mid + 1; else hi = mid; }
    const i = Math.max(1, lo);
    const seg = pc[i] - pc[i - 1] || 1;
    const t = (distM - pc[i - 1]) / seg;
    const a = coords[i - 1], b = coords[i];
    return { pt: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] as [number, number], heading: bearingDeg(a[0], a[1], b[0], b[1]) };
  }, []);

  const stopDemo = useCallback(() => {
    if (R.current.demo) {
      clearInterval(R.current.demo.timer);
      R.current.demo = null;
      setDemo(false);
    }
  }, []);
  stopDemoRef.current = stopDemo;

  const startDemo = useCallback(() => {
    if (!R.current.route) { toast('Show a route first, then tap Demo drive.'); return; }
    if (!R.current.nav) setNavTrue();
    R.current.demo = { dist: 0, speed: 11, timer: null };
    setDemo(true);
    toast('Demo drive — watch the 3D view follow the route.');
    R.current.demo.timer = setInterval(() => {
      if (!R.current.demo) return;
      R.current.demo.dist += R.current.demo.speed * 0.2;
      const p = posAlongRoute(R.current.demo.dist);
      onUserPos(p.pt[0], p.pt[1], p.heading, R.current.demo.speed, 10);
      if (R.current.demo && R.current.demo.dist >= (R.current.route?.totalGeom || 0) - 5) stopDemo();
    }, 200);
  }, [onUserPos, posAlongRoute, stopDemo, toast]);

  /* ---------- navigation on/off ---------- */
  const setNavTrue = useCallback(() => {
    R.current.nav = true;
    R.current._turnAlerts = null; // fresh alert dedupe for this ride
    setNav(true);
    startGps();
    R.current.accWarned = false;
    try {
      const LN: any = (window as any).Capacitor?.Plugins?.LocalNotifications;
      if (LN?.requestPermissions) void LN.requestPermissions().catch(() => undefined);
    } catch { /* web */ }
    try { ALT_LAYER_IDS.forEach((id) => mapRef.current?.setPaintProperty(id, 'line-opacity', 0)); } catch { /* layers not ready */ }
    if (navigator.wakeLock) {
      navigator.wakeLock.request('screen').then((w: any) => { R.current.wakeLock = w; }).catch(() => undefined);
    }
    if (R.current.route && R.current.myLoc && !R.current.demo) {
      const startPt = R.current.route.coords[0];
      const dStart = hav(startPt[0], startPt[1], R.current.myLoc.lon, R.current.myLoc.lat);
      if (dStart > 75 && R.current.to) {
        const a: PlacePoint = { lon: R.current.myLoc.lon, lat: R.current.myLoc.lat, label: 'My location', title: 'My location', lockToGps: true };
        R.current.from = a;
        setFromText('My location');
        toast('Recalculating route from your exact location…');
        doRouteRef.current?.();
      }
    }
    if (R.current.myLoc && !R.current.demo) {
      onUserPos(R.current.myLoc.lon, R.current.myLoc.lat, R.current.heading, R.current.speedMs);
    }
    toast('3D nav view — tilted, heading-up. Tap Stop to exit.');
    setTimeout(() => apiRef.current.updatePoiTop?.(), 80);
  }, [onUserPos, startGps, toast]);

  const setNavFalse = useCallback(() => {
    R.current.nav = false;
    setNav(false);
    stopDemo();
    setArFalse();
    setTurnMarker(null);
    setLine('nextseg', []);
    ALT_LAYER_IDS.forEach((id) => { try { mapRef.current?.setPaintProperty(id, 'line-opacity', id.includes('casing') ? 0.5 : 0.55); } catch { /* noop */ } });
    if (R.current.wakeLock) { R.current.wakeLock.release().catch(() => undefined); R.current.wakeLock = null; }
    mapRef.current?.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 800 });
    setTimeout(() => apiRef.current.updatePoiTop?.(), 80);
  }, [setLine, setTurnMarker, stopDemo]);
  endNavRef.current = setNavFalse;

  function setArFalse() {
    R.current.ar = false;
    setAr(false);
    if (arStreamRef.current) {
      arStreamRef.current.getTracks().forEach((t: any) => t.stop());
      arStreamRef.current = null;
    }
    if (arVideoRef.current) arVideoRef.current.srcObject = null;
  }
  const arStreamRef = useRef<any>(null);

  const toggleAr = useCallback(() => {
    const on = !R.current.ar;
    R.current.ar = on;
    setAr(on);
    if (on) {
      if (!R.current.nav) setNavTrue();
      if (navigator.mediaDevices?.getUserMedia) {
        navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
          .then((stream) => {
            arStreamRef.current = stream;
            if (arVideoRef.current) arVideoRef.current.srcObject = stream;
          })
          .catch(() => toast('Camera blocked — showing ribbon over guide background. Allow camera in Safari settings.'));
      }
      toast('AR cam — point phone forward, follow the cyan ribbon.');
    } else {
      if (arStreamRef.current) { arStreamRef.current.getTracks().forEach((t: any) => t.stop()); arStreamRef.current = null; }
      if (arVideoRef.current) arVideoRef.current.srcObject = null;
    }
  }, [setNavTrue, toast]);

  /* keep imperative API fresh for map callbacks */
  /* watch-face image export (static route snapshot for Fastrack custom face) */
  function exportWatchImage() {
    const route = R.current.route as RouteData | null;
    if (!route) { toast('Show a route first.'); return; }
    const W = 410, H = 502, PAD = 46, coords = route.coords;
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    coords.forEach((c) => { minLon = Math.min(minLon, c[0]); maxLon = Math.max(maxLon, c[0]); minLat = Math.min(minLat, c[1]); maxLat = Math.max(maxLat, c[1]); });
    const lonToTileX = (lon: number, z: number) => ((lon + 180) / 360) * Math.pow(2, z);
    const latToTileY = (lat: number, z: number) => {
      const r = (lat * Math.PI) / 180;
      return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * Math.pow(2, z);
    };
    let zoom = 9, chosen: any = null;
    for (let z = 15; z >= 9; z--) {
      const x1 = lonToTileX(minLon, z) * 256, x2 = lonToTileX(maxLon, z) * 256;
      const y1 = latToTileY(maxLat, z) * 256, y2 = latToTileY(minLat, z) * 256;
      if (Math.abs(x2 - x1) < W - 2 * PAD && Math.abs(y2 - y1) < H - 2 * PAD - 40) { zoom = z; chosen = { x1, x2, y1, y2 }; break; }
    }
    if (!chosen) {
      chosen = { x1: lonToTileX(minLon, 9) * 256, x2: lonToTileX(maxLon, 9) * 256, y1: latToTileY(maxLat, 9) * 256, y2: latToTileY(minLat, 9) * 256 };
      zoom = 9;
    }
    const cx = (chosen.x1 + chosen.x2) / 2, cy = (chosen.y1 + chosen.y2) / 2;
    const ox = cx - W / 2, oy = cy - (H - 40) / 2 - 10;
    const px = (lon: number) => lonToTileX(lon, zoom) * 256 - ox;
    const py = (lat: number) => latToTileY(lat, zoom) * 256 - oy;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#eef3f8'; ctx.fillRect(0, 0, W, H);
    const tx0 = Math.floor(ox / 256), ty0 = Math.floor(oy / 256);
    const tx1 = Math.floor((ox + W) / 256), ty1 = Math.floor((oy + H) / 256);
    const total = (tx1 - tx0 + 1) * (ty1 - ty0 + 1);
    let loaded = 0;
    const finish = () => {
      ctx.beginPath();
      coords.forEach((c, i) => { const X = px(c[0]), Y = py(c[1]); if (i === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y); });
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 11; ctx.stroke();
      ctx.strokeStyle = '#12c8ec'; ctx.lineWidth = 6; ctx.stroke();
      const dot = (c: [number, number], txt: string, color: string) => {
        const X = px(c[0]), Y = py(c[1]);
        ctx.beginPath(); ctx.arc(X, Y, 15, 0, 7); ctx.fillStyle = color; ctx.fill();
        ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = 'bold 15px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(txt, X, Y + 1);
      };
      dot(coords[0], 'A', '#1db954');
      dot(coords[coords.length - 1], 'B', '#e63946');
      ctx.fillStyle = 'rgba(10,20,35,.88)';
      ctx.beginPath();
      if ((ctx as any).roundRect) (ctx as any).roundRect(10, H - 64, W - 20, 52, 14); else ctx.rect(10, H - 64, W - 20, 52);
      ctx.fill();
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.font = 'bold 19px sans-serif';
      ctx.fillText(`${fmtDist(route.distance)} · ${fmtDur(route.duration)}`, W / 2, H - 42);
      ctx.font = '11px sans-serif'; ctx.fillStyle = 'rgba(20,32,46,.75)';
      ctx.fillText('© OpenStreetMap contributors', W / 2, H - 8);
      canvas.toBlob((blob) => {
        if (!blob) { toast('Could not create image.'); return; }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = 'fs1pro-route-map.png';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        toast('Map image downloaded — set it as Custom watch face in Fastrack app.');
      }, 'image/png');
    };
    toast('Making watch map image…');
    if (total === 0) { finish(); return; }
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let ty = ty0; ty <= ty1; ty++) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => { ctx.drawImage(img, tx * 256 - ox, ty * 256 - oy, 256, 256); loaded++; if (loaded >= total) finish(); };
        img.onerror = () => { loaded++; if (loaded >= total) finish(); };
        img.src = `https://tile.openstreetmap.org/${zoom}/${tx}/${ty}.png`;
      }
    }
  }

  function updatePoiTopImpl() {
    const bar = poiBarRef.current; if (!bar) return;
    const anchor = R.current.nav ? document.getElementById('nextTurn') : searchCardRef.current;
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    if (r.height > 0) bar.style.top = `${r.bottom + 8}px`;
  }

  /* ---------- map init ---------- */
  useEffect(() => {
    if (!mapDivRef.current) return;
    let map: any;
    try {
      map = new maplibregl.Map({
        container: mapDivRef.current, style: theme === 'light' ? CARTO_URL : DARK_URL,
        center: [72.8777, 19.0760], zoom: 5, pitch: 0, bearing: 0,
        attributionControl: { compact: true }, fadeDuration: 0, preserveDrawingBuffer: true,
      });
    } catch {
      map = new maplibregl.Map({
        container: mapDivRef.current, style: 'https://demotiles.maplibre.org/style.json',
        center: [72.8777, 19.0760], zoom: 5, attributionControl: { compact: true },
      });
    }
    mapRef.current = map;
    map.dragRotate.disable();
    map.touchPitch.disable();
    map.keyboard.disable();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false, showZoom: false }), 'bottom-right');

    map.on('load', () => { addLayers(map); });
    map.on('styledata', () => {
      try {
        if (map.isStyleLoaded() && map.getStyle() && !map.getSource('remain')) {
          addLayers(map);
          if (R.current.route) { setLine('remain', R.current.route.coords); restoreAltLines(); }
        }
      } catch { /* mid-load */ }
    });
    ['alt-line', 'alt2-line', 'alt3-line'].forEach((layerId) => {
      map.on('click', layerId, () => {
        if (R.current.nav) return;
        const ri = R.current.altMap[layerId];
        if (ri != null && R.current.rawRoutes) apiRef.current.showRoute(R.current.rawRoutes, ri);
      });
    });
    map.on('moveend', () => {
      if (R.current.pinMode) {
        const c = map.getCenter();
        R.current.pinPlace = { lon: c.lng, lat: c.lat, label: 'Dropped pin', title: 'Dropped pin' };
        setPinLabel('Locating…');
        reverseLabel(c.lng, c.lat).then((lbl) => {
          R.current.pinPlace = { lon: c.lng, lat: c.lat, label: lbl, title: lbl.split(',')[0] };
          setPinLabel(lbl);
        });
      }
    });

    // long-press drop pin
    const container = map.getContainer() as HTMLElement;
    let pressTimer: any = null;
    let startPos: { x: number; y: number } | null = null;
    let dropMarker: any = null;
    const clearPress = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } };
    const onDown = (e: PointerEvent) => {
      if (R.current.nav || R.current.pinMode) return;
      startPos = { x: e.clientX, y: e.clientY };
      clearPress();
      pressTimer = setTimeout(() => {
        pressTimer = null;
        if (!startPos) return;
        const rect = container.getBoundingClientRect();
        const pt = map.unproject([startPos.x - rect.left, startPos.y - rect.top]);
        if (dropMarker) dropMarker.remove();
        const el = document.createElement('div');
        el.className = 'poiPin dropPin';
        el.innerHTML = '<svg viewBox="0 0 24 24"><use href="#i-pin"/></svg>';
        dropMarker = new maplibregl.Marker({ element: el }).setLngLat([pt.lng, pt.lat]).addTo(map);
        let lbl = 'Dropped pin';
        const wrap = document.createElement('div'); wrap.className = 'dropPop';
        const b = document.createElement('b'); b.textContent = 'Dropped pin';
        const sm = document.createElement('small'); sm.textContent = 'Locating…';
        const go = document.createElement('button'); go.className = 'poiGo'; go.type = 'button'; go.textContent = 'Directions here';
        const altBtn = document.createElement('button'); altBtn.className = 'poiAlt'; altBtn.type = 'button'; altBtn.textContent = 'Save as Home';
        wrap.append(b, sm, go, altBtn);
        const pop = new maplibregl.Popup({ offset: 18 }).setLngLat([pt.lng, pt.lat]).setDOMContent(wrap).addTo(map);
        go.addEventListener('click', () => {
          const dest: PlacePoint = { lon: pt.lng, lat: pt.lat, label: lbl, title: lbl.split(',')[0] };
          R.current.to = dest;
          setToText(dest.title);
          apiRef.current.setMarker?.('b', [pt.lng, pt.lat], lbl);
          pop.remove();
          if (dropMarker) { dropMarker.remove(); dropMarker = null; }
          apiRef.current.doRoute?.();
        });
        altBtn.addEventListener('click', () => apiRef.current.saveHome?.(pt.lng, pt.lat, lbl));
        reverseLabel(pt.lng, pt.lat).then((found) => { lbl = found; sm.textContent = found; });
      }, 550);
    };
    const onMove = (e: PointerEvent) => {
      if (startPos && Math.hypot(e.clientX - startPos.x, e.clientY - startPos.y) > 10) clearPress();
    };
    container.addEventListener('pointerdown', onDown);
    container.addEventListener('pointermove', onMove);
    container.addEventListener('pointerup', clearPress);
    container.addEventListener('pointercancel', clearPress);

    startGps();

    // ?demo=1 auto-preview: Churchgate -> Bandra simulated drive
    try {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get('demo') === '1') {
        map.once('load', () => {
          const from: PlacePoint = { lon: 72.8777, lat: 19.0760, label: 'Churchgate', title: 'Churchgate', lockToGps: false };
          const to: PlacePoint = { lon: 72.8405, lat: 19.0596, label: 'Bandra', title: 'Bandra' };
          R.current.from = from; R.current.to = to;
          setFromText('Churchgate'); setToText('Bandra');
          fetchRoutes('car', from, to)
            .then((routes) => {
              apiRef.current.showRoute(routes, 0);
              setTimeout(() => apiRef.current.startDemo?.(), 1200);
            })
            .catch(() => undefined);
        });
      }
    } catch { /* noop */ }

    return () => {
      clearPress();
      container.removeEventListener('pointerdown', onDown);
      container.removeEventListener('pointermove', onMove);
      container.removeEventListener('pointerup', clearPress);
      container.removeEventListener('pointercancel', clearPress);
      if (R.current.watchId != null && navigator.geolocation) navigator.geolocation.clearWatch(R.current.watchId);
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- tabs pill ---------- */
  const positionModePill = useCallback((animate: boolean) => {
    const pill = modePillRef.current;
    const idx = ['car', 'bike', 'foot'].indexOf(modeRef.current);
    if (!pill || idx < 0) return;
    if (!animate) {
      pill.style.transition = 'none';
      pill.style.transform = `translateX(${idx * 100}%)`;
      void pill.offsetWidth;
      pill.style.transition = '';
    } else {
      pill.style.transform = `translateX(${idx * 100}%)`;
    }
    modeRowRef.current?.classList.add('pillReady');
  }, []);

  useLayoutEffect(() => {
    positionModePill(false);
    const t = setTimeout(() => positionModePill(false), 60);
    if (document.fonts?.ready) document.fonts.ready.then(() => positionModePill(false)).catch(() => undefined);
    const onResize = () => { positionModePill(false); updatePoiTopImpl(); };
    window.addEventListener('resize', onResize);
    return () => { clearTimeout(t); window.removeEventListener('resize', onResize); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- POI docking observer ---------- */
  useEffect(() => {
    const card = searchCardRef.current;
    if (!card || !('ResizeObserver' in window)) return;
    let raf: any = null;
    const obs = new ResizeObserver(() => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => updatePoiTopImpl());
    });
    obs.observe(card);
    window.addEventListener('load', updatePoiTopImpl);
    const boot = requestAnimationFrame(() => updatePoiTopImpl());
    return () => { obs.disconnect(); cancelAnimationFrame(raf); cancelAnimationFrame(boot); window.removeEventListener('load', updatePoiTopImpl); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- search fields ---------- */
  const lastSuggRef = R.current.lastSugg as Record<string, { q: string; list: Place[] }>;

  const runSearch = useCallback((which: 'from' | 'to') => {
    const input = which === 'from' ? fromInputRef.current : toInputRef.current;
    const q = (input?.value || '').trim();
    const setter = which === 'from' ? setSuggFrom : setSuggTo;
    if (q.length < 3) { setter(emptySugg()); return; }
    let shownFuzzy = false;
    const prev = lastSuggRef[which];
    if (prev?.list?.length) {
      const fz = fuzzyFilter(q, prev.list);
      if (fz.length && lev(normQ(q), normQ(prev.q || '')) <= 2) {
        setter({ open: true, list: fz, loading: true, hl: -1, msg: '' });
        shownFuzzy = true;
      }
    }
    if (!shownFuzzy) setter((s) => ({ ...s, open: true, loading: true, hl: -1, msg: '' }));
    searchPlacesP(q, R.current.myLoc, savedHomeRef.current, (merged) => {
      const cur = (which === 'from' ? fromTextRef.current : toTextRef.current).trim();
      if (cur === q) setter({ open: true, list: merged, loading: false, hl: -1, msg: '' });
    }).then((list) => {
      const cur = (which === 'from' ? fromTextRef.current : toTextRef.current).trim();
      if (cur !== q) return;
      if (list.length) {
        lastSuggRef[which] = { q, list: list.slice() };
        setter({ open: true, list, loading: false, hl: -1, msg: '' });
      } else if (!shownFuzzy) {
        setter({ open: true, list: [], loading: false, hl: -1, msg: 'No matches — try a nearby town name, e.g. Shivamogga' });
      } else {
        setter((s) => ({ ...s, loading: false }));
      }
    }).catch(() => {
      if (!shownFuzzy) setter({ open: true, list: [], loading: false, hl: -1, msg: 'Search unavailable — check connection' });
      else setter((s) => ({ ...s, loading: false }));
    });
  }, [lastSuggRef]);

  const debRef = useRef<Record<string, any>>({});
  const onFieldChange = (which: 'from' | 'to', value: string) => {
    if (which === 'from') {
      setFromText(value);
      const cur = R.current.from;
      if (cur && value.trim() !== cur.title && value.trim() !== cur.label) R.current.from = null;
      if (!value.trim()) R.current.from = null;
    } else {
      setToText(value);
      const cur = R.current.to;
      if (cur && value.trim() !== cur.title && value.trim() !== cur.label) R.current.to = null;
      if (!value.trim()) R.current.to = null;
      if (pointsDest && (!value.trim() || (cur && value.trim() !== cur.title && value.trim() !== cur.label))) {
        pointsSeqRef.current++;
        setPointsDest(null); setModeOpts([]); setPointsLoading(false);
        if (R.current.markers.b) { R.current.markers.b.remove(); R.current.markers.b = null; }
      }
    }
    clearTimeout(debRef.current[which]);
    debRef.current[which] = setTimeout(() => runSearch(which), 200);
  };

  const toggleCustomStart = () => {
    const next = !customStart;
    setCustomStart(next);
    customStartRef.current = next;
    if (!next) {
      R.current.from = null;
      setFromText('');
      setSuggFrom(emptySugg());
    } else {
      setTimeout(() => fromInputRef.current?.focus(), 60);
    }
  };

  const pickSuggestion = (which: 'from' | 'to', p: Place) => {
    const obj: PlacePoint = { lon: p.lon, lat: p.lat, label: p.label, title: p.title, lockToGps: false };
    if (which === 'from') {
      R.current.from = obj; setFromText(p.title); setSuggFrom(emptySugg());
      setMarker('a', [p.lon, p.lat], p.label);
      if (pointsDest && R.current.to) enterPoints(R.current.to);
    } else {
      R.current.to = obj; setToText(p.title); setSuggTo(emptySugg());
      setMarker('b', [p.lon, p.lat], p.label);
      enterPoints(obj);
    }
  };

  const onFieldKey = (which: 'from' | 'to') => (e: React.KeyboardEvent<HTMLInputElement>) => {
    const sugg = which === 'from' ? suggFrom : suggTo;
    const setter = which === 'from' ? setSuggFrom : setSuggTo;
    const rows = sugg.list;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!rows.length) return;
      e.preventDefault();
      const hl = e.key === 'ArrowDown' ? Math.min(sugg.hl + 1, rows.length - 1) : Math.max(sugg.hl - 1, 0);
      setter({ ...sugg, hl });
      requestAnimationFrame(() => {
        const box = which === 'from' ? fromSuggRef.current : toSuggRef.current;
        box?.querySelectorAll('.suggRow')?.[hl]?.scrollIntoView({ block: 'nearest' });
      });
    } else if (e.key === 'Enter') {
      if (sugg.hl >= 0 && rows[sugg.hl]) { e.preventDefault(); pickSuggestion(which, rows[sugg.hl]); }
      else if (which === 'to') { e.preventDefault(); (e.target as HTMLInputElement).blur(); planRide(); }
    } else if (e.key === 'Escape') {
      setter(emptySugg());
    }
  };

  /* position suggestion boxes under their inputs (card level, outside accordion) */
  useLayoutEffect(() => {
    const place = (input: HTMLInputElement | null, box: HTMLDivElement | null) => {
      if (!input || !box || !searchCardRef.current) return;
      const ir = input.getBoundingClientRect();
      const cr = searchCardRef.current.getBoundingClientRect();
      box.style.left = `${ir.left - cr.left}px`;
      box.style.width = `${ir.width}px`;
      box.style.top = `${ir.bottom - cr.top + 6}px`;
    };
    if (suggFrom.open) place(fromInputRef.current, fromSuggRef.current);
    if (suggTo.open) place(toInputRef.current, toSuggRef.current);
  }, [suggFrom, suggTo, searchCollapsed]);

  /* outside tap closes suggestions */
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element;
      if (t.closest && !t.closest('.field') && !t.closest('.suggest')) {
        setSuggFrom(emptySugg()); setSuggTo(emptySugg());
      }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawerOpen(false); };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => { document.removeEventListener('pointerdown', onDown); window.removeEventListener('keydown', onKey); };
  }, []);

  /* ---------- AR ribbon ---------- */
  const arPath = (type?: string, mod?: string) => {
    if (!type || type === 'arrive') return '';
    if (type === 'turn' || type === 'end of road') {
      if (mod === 'left' || mod === 'slight left') return 'M200,830 C202,640 196,500 168,392 C132,300 58,252 -30,238';
      if (mod === 'right' || mod === 'slight right') return 'M200,830 C198,640 204,500 232,392 C268,300 342,252 430,238';
      if (mod === 'uturn') return 'M200,830 C202,620 214,450 268,348 C304,278 372,262 422,308';
    }
    if (type === 'fork') {
      if (mod === 'left') return 'M200,830 C202,640 196,500 168,392 C132,300 58,252 -30,238';
      if (mod === 'right') return 'M200,830 C198,640 204,500 232,392 C268,300 342,252 430,238';
    }
    if (type === 'roundabout' || type === 'rotary') return 'M200,830 C205,620 250,470 310,400 C352,350 330,290 268,286 C220,283 196,330 224,372 C238,392 262,392 270,372';
    if (type === 'merge') return 'M200,830 C250,640 300,500 330,380 C345,320 350,260 348,180';
    return 'M200,830 C200,650 200,440 200,150';
  };

  /* ---------- sheet drag (drawer) ---------- */
  const sheetRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startY: number; dy: number; moved: boolean; active: boolean }>({ startY: 0, dy: 0, moved: false, active: false });
  const onHandlePointerDown = (e: React.PointerEvent) => {
    dragRef.current = { startY: e.clientY, dy: 0, moved: false, active: true };
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    sheetRef.current?.classList.add('dragging');
  };
  const onHandlePointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d.active) return;
    d.dy = e.clientY - d.startY;
    if (Math.abs(d.dy) > 6) d.moved = true;
    const sheet = sheetRef.current; if (!sheet) return;
    if (d.dy > 0) sheet.style.translate = `0 ${d.dy}px`;
    else if (sheetCollapsed) sheet.style.translate = `0 ${d.dy * 0.35}px`;
  };
  const onHandlePointerEnd = () => {
    const d = dragRef.current;
    const sheet = sheetRef.current;
    if (sheet) { sheet.classList.remove('dragging'); sheet.style.translate = ''; }
    if (d.active && d.moved) {
      R.current.dragMoved = true;
      if (d.dy > 64) setSheetCollapsed(true);
      else if (d.dy < -40) setSheetCollapsed(false);
    }
    d.active = false; d.dy = 0; d.moved = false;
  };
  const onHandleClick = () => {
    if (R.current.dragMoved) { R.current.dragMoved = false; return; }
    setSheetCollapsed((c) => !c);
  };

  const greetRef = useRef<HTMLDivElement>(null);

  /* ---------- ESP32 live frame sender ---------- */
  const espFailToastRef = useRef(0);
  useEffect(() => {
    if (!esp32On || !(nav || routeDatas.length > 0)) return;
    let stopped = false;
    const tick = async () => {
      const map = mapRef.current;
      if (!map || stopped) return;
      const src: HTMLCanvasElement = map.getCanvas();
      if (!src.width || !src.height) return;
      const side = Math.round(Math.min(src.width, src.height) * 0.62);
      const cx = src.width / 2, cy = src.height * 0.58;
      const out = document.createElement('canvas');
      out.width = 240; out.height = 240;
      const ctx = out.getContext('2d'); if (!ctx) return;
      ctx.fillStyle = '#111318'; ctx.fillRect(0, 0, 240, 240);
      ctx.drawImage(src, cx - side / 2, cy - side / 2, side, side, 0, 0, 240, 240);
      const blob: Blob | null = await new Promise((res) => out.toBlob(res, 'image/jpeg', 0.72));
      if (!blob || stopped) return;
      const host = (esp32Host || 'esp32-nav.local').trim().replace(/^https?:\/\//, '').replace(/\/$/, '');
      try {
        await fetch(`http://${host}/frame`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
      } catch (e: any) {
        const now = Date.now();
        if (now - espFailToastRef.current > 8000) {
          espFailToastRef.current = now;
          const msg = String(e?.message || e).toLowerCase();
          let hint = 'ESP32 display not reachable — check hotspot/IP in the menu';
          if (msg.includes('mixed content') || window.location.protocol === 'https:' && host !== 'esp32-nav.local') {
            hint = 'This HTTPS page can’t reach the ESP32 over HTTP. Test from the plain-http laptop server (same Wi‑Fi), or use the Mac/Capacitor build.';
          } else if (msg.includes('opaque') || msg.includes('cors') || msg.includes('fetch failed') || msg.includes('network')) {
            hint = `Can’t reach http://${host} — is it a plain IP (not *.local) and is the phone on the same Wi‑Fi as the ESP32?`;
          }
          toast(hint, 5200);
        }
      }
    };
    const id = setInterval(tick, 1100);
    void tick();
    return () => { stopped = true; clearInterval(id); };
  }, [esp32On, nav, routeDatas.length, esp32Host, toast]);

  /* ---------- satellite ---------- */
  const toggleSat = () => {
    const next = !sat;
    setSat(next);
    R.current.sat = next;
    try { mapRef.current?.setStyle(next ? SAT_STYLE : (theme === 'light' ? CARTO_URL : DARK_URL)); } catch { /* noop */ }
    setTimeout(() => { ensureLayers(); updatePoiTopImpl(); }, 600);
  };

  /* ---------- derived ---------- */
  const route = routeDatas[primaryIdx] || null;
  const aLabel = customStart && R.current.from && !R.current.from.lockToGps
    ? (R.current.from.title || R.current.from.label)
    : hasLoc ? (myLabel || tr.myLoc) : tr.noLoc;
  const fmtShort = (s: number) => { const h = Math.floor(s / 3600); const m = Math.round((s % 3600) / 60); return h > 0 ? `${h}hr ${m}m` : `${m}m`; };
  const selOpt = modeOpts.find((o) => o.mode === selMode) || null;
  const selModeName = selMode === 'car' ? tr.car : selMode === 'bike' ? tr.bike : tr.walk;
  const doShareText = async (text: string) => {
    const url = window.location.href;
    try {
      if ((navigator as any).share) { await (navigator as any).share({ title: 'MotoNav route', text, url }); return; }
    } catch (e: any) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(`${text}\n${url}`); toast('Route copied — paste anywhere to share'); }
    catch { toast(text); }
  };
  const sharePoints = async () => {
    if (!selOpt || !pointsDest) return;
    const tail = selOpt.dur != null && selOpt.dist != null ? ` · ${fmtDur(selOpt.dur)} · ${fmtDist(selOpt.dist)}` : '';
    await doShareText(`${aLabel} → ${pointsDest.title}${tail}`);
  };
  const applySelectedMode = (startNav: boolean) => {
    if (!selOpt?.raw) return;
    const a = R.current.from;
    if (a) setMarker('a', [a.lon, a.lat], a.label || a.title);
    setMode(selMode); modeRef.current = selMode;
    pointsSeqRef.current++;
    setPointsDest(null); setModeOpts([]); setPointsLoading(false);
    showRoute(selOpt.raw, 0);
    if (startNav) setTimeout(() => { try { apiRef.current.setNavTrue?.(); } catch { /* noop */ } }, 60);
  };
  const swapPoints = () => {
    const b = R.current.to; if (!b) return;
    const a = resolveA(); if (!a) return;
    R.current.from = { lon: b.lon, lat: b.lat, label: b.label, title: b.title, lockToGps: false };
    setFromText(b.title);
    setCustomStart(true); customStartRef.current = true;
    setMarker('a', [b.lon, b.lat], b.label);
    enterPoints(a);
  };
  const fastestIdx = routeDatas.length ? routeDatas.reduce((best, d, i) => (d.duration < routeDatas[best].duration ? i : best), 0) : 0;
  const shortestIdx = routeDatas.length ? routeDatas.reduce((best, d, i) => (d.distance < routeDatas[best].distance ? i : best), 0) : 0;
  const viaNameOf = (d: RouteData) => {
    let best: any = null;
    d.steps.forEach((s) => { if (s.name && (!best || s.distance > (best.distance || 0))) best = s; });
    return best ? best.name : '';
  };
  const appClass = [
    'app',
    nav ? 'nav-on' : '',
    ar ? 'ar-on' : '',
    searchCollapsed ? 'search-collapsed' : '',
    sheetCollapsed ? 'sheet-collapsed' : '',
    routeDatas.length ? 'has-route' : '',
    pointsDest ? 'points-on' : '',
    customStart ? '' : 'simpleStart',
    drawerOpen ? 'drawer-open' : '',
  ].filter(Boolean).join(' ');

  const bleBusy = bleStatus.phase === 'scanning' || bleStatus.phase === 'connecting';
  const bleStateLabel = bleStatus.phase === 'connected' ? 'On' : bleBusy ? 'Connecting…' : 'Off';
  const toggleBle = useCallback(() => {
    const c = getBle();
    if (c.status.phase === 'connected' || c.status.phase === 'scanning' || c.status.phase === 'connecting') {
      void c.disconnect();
      return;
    }
    setBleOn(true);
    try { localStorage.setItem('fsnav-ble-on', '1'); } catch { /* ignore */ }
    void c.connect();
  }, [getBle]);

  const suggBox = (which: 'from' | 'to', sugg: SuggState, ref: React.RefObject<HTMLDivElement>) => {
    if (!sugg.open) return null;
    return (
      <div ref={ref} className={`suggest${sugg.loading ? ' searching' : ''}`}>
        {sugg.loading && !sugg.list.length ? (
          <div className="suggMsg"><span className="spin" />Searching…</div>
        ) : sugg.list.length ? (
          sugg.list.map((p, i) => (
            <button
              key={`${p.lon},${p.lat},${i}`}
              type="button"
              className={`suggRow${sugg.hl === i ? ' hl' : ''}`}
              onMouseEnter={() => { const setter = which === 'from' ? setSuggFrom : setSuggTo; setter((s) => ({ ...s, hl: i })); }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pickSuggestion(which, p)}
            >
              <span className={`suggPin${which === 'from' ? ' from' : ''}`}><svg className="icSvg" viewBox="0 0 24 24"><use href="#i-pin" /></svg></span>
              <span className="suggMid">
                <span className="suggTitle">{p.title}</span>
                <span className="suggSub">{p.sub}{R.current.myLoc ? ` · ${fmtDist(hav(R.current.myLoc.lon, R.current.myLoc.lat, p.lon, p.lat))} away` : ''}</span>
              </span>
              <span className="suggKind">{p.kind || 'Place'}</span>
            </button>
          ))
        ) : (
          <div className="suggMsg">{sugg.msg || 'No matches — try a nearby town name, e.g. Shivamogga'}</div>
        )}
      </div>
    );
  };

  apiRef.current = {
    showRoute, doRoute, rerouteNow, fetchPois, setMarker, saveHome, startDemo, exportWatchImage, startGps, setNavTrue,
    updatePoiTop: () => updatePoiTopImpl(),
  };

  return (
    <div className={appClass}>
      <Sprite />
      <div ref={mapDivRef} className="map" />

      {ar && (
        <div className="arView">
          <video ref={arVideoRef} autoPlay playsInline muted />
          <svg className="arSvg" viewBox="0 0 400 800" preserveAspectRatio="none">
            <path d={arPath(navInfo?.type, navInfo?.mod)} fill="none" stroke="rgba(255,255,255,.92)" strokeWidth="42" strokeLinecap="round" />
            <path d={arPath(navInfo?.type, navInfo?.mod)} fill="none" stroke="#12c8ec" strokeWidth="31" strokeLinecap="round" />
          </svg>
          <div className="arHint">AR guide ribbon — follow the road, ribbon shows the next turn</div>
          <div className="arLabel">{navInfo ? (navInfo.arrived ? 'You arrived' : `${navInfo.dist} — ${navInfo.instr}`) : '—'}</div>
          <button className="arExit" type="button" onClick={toggleAr}><Icon n="nav" /> Map view</button>
        </div>
      )}

      {nav && (
        <>
          <div className="nextTurn" id="nextTurn">
            <div className="ntArrow" key={`${navInfo?.key}-${navInfo?.rot}`}><Icon n={navInfo?.key || 'up'} rot={navInfo?.rot || 0} /></div>
            <div>
              <div className="ntDist">{navInfo?.dist || ''}</div>
              <div className="ntInstr" key={navInfo?.instr} >{navInfo?.instr || ''}</div>
            </div>
          </div>
          <div className="compass">
            <div className="compassRose" ref={compassRoseRef}><div className="n">N</div><div className="needle" /></div>
            <div className="compassDeg" ref={compassDegRef}>0°</div>
          </div>
          <div className="hudPills">
            <div className="pill cyan">{navInfo ? <><Icon n={navInfo.key} rot={navInfo.rot} />{navInfo.dist}</> : '—'}</div>
            <div className="pill">{speedKmh} km/h</div>
            <button className="pill pillbtn" type="button" onClick={() => rerouteNow('manual', true)}><Icon n="reroute" /> Re-route</button>
          </div>
        </>
      )}

      <div className="drawerScrim" onClick={() => setDrawerOpen(false)} aria-hidden="true" />
      <aside className="drawer" aria-label="Settings">
        <div className="drawerHead">
          <img className="brandIcon" src={motonavIcon} alt="" width="34" height="34" />
          <h2>MotoNav</h2>
          <button className="chevBtn drawerClose" type="button" aria-label="Close menu" onClick={() => setDrawerOpen(false)}><svg viewBox="0 0 24 24"><use href="#i-x" /></svg></button>
        </div>
        <div className="drawerLabel">Account</div>
        <input
          className="drawerInput" type="text" placeholder="Your name" autoComplete="name"
          value={riderName} aria-label="Your name"
          onChange={(e) => {
            setRiderName(e.target.value);
            try { localStorage.setItem('fsnav-name', e.target.value); } catch { /* ignore */ }
          }}
        />
        <div className="drawerLabel">Appearance</div>
        <div className="themeSeg" role="group" aria-label="Theme">
          <button type="button" className={theme === 'dark' ? 'on' : ''} aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}><Icon n="moon" />Dark</button>
          <button type="button" className={theme === 'light' ? 'on' : ''} aria-pressed={theme === 'light'} onClick={() => setTheme('light')}><Icon n="sun" />Light</button>
        </div>
        <div className="drawerLabel">Language</div>
        <div className="themeSeg" role="group" aria-label="Language">
          <button type="button" className={lang === 'en' ? 'on' : ''} aria-pressed={lang === 'en'} onClick={() => pickLang('en')}>English</button>
          <button type="button" className={lang === 'kn' ? 'on' : ''} aria-pressed={lang === 'kn'} onClick={() => pickLang('kn')}>ಕನ್ನಡ</button>
          <button type="button" className={lang === 'hi' ? 'on' : ''} aria-pressed={lang === 'hi'} onClick={() => pickLang('hi')}>हिन्दी</button>
        </div>
        <div className="drawerLabel">Saved pins</div>
        <button className="drawerRow" type="button" onClick={() => { setDrawerOpen(false); applyPinMode(true); }}>
          <Icon n="pin" /><span>Drop a pin</span>
        </button>
        {savedHome ? (
          <button className="drawerRow" type="button" onClick={() => { setDrawerOpen(false); routeToHome(); }}>
            <Icon n="home" /><span>Home</span><span className="drawerState">Route</span>
          </button>
        ) : (
          <p className="drawerHint">Drop a pin on your home and choose “Save as Home” to route back in one tap.</p>
        )}
        {savedPins.map((p, i) => (
          <div className="drawerPinRow" key={`${p.lon},${p.lat},${i}`}>
            <button className="drawerRow" type="button" onClick={() => { setDrawerOpen(false); routeToPin(p); }}>
              <Icon n="pin" /><span>{p.title}</span><span className="drawerState">Route</span>
            </button>
            <button
              className="drawerPinDel" type="button" aria-label={`Remove ${p.title}`}
              onClick={() => {
                const next = savedPins.filter((x) => x !== p);
                setSavedPins(next);
                try { localStorage.setItem('fsnav-pins', JSON.stringify(next)); } catch { /* ignore */ }
              }}
            >
              <svg viewBox="0 0 24 24"><use href="#i-x" /></svg>
            </button>
          </div>
        ))}
        <div className="drawerLabel">Map</div>
        <button className="drawerRow" type="button" onClick={toggleSat} aria-pressed={sat}>
          <Icon n="layers" /><span>Satellite view</span><span className="drawerState">{sat ? 'On' : 'Off'}</span>
        </button>
        <div className="drawerLabel">ESP32 display</div>
        <input
          className="drawerInput" type="text" placeholder="esp32-nav.local or 192.168.x.x"
          value={esp32Host} autoComplete="off" enterKeyHint="go"
          aria-label="ESP32 address"
          onChange={(e) => {
            setEsp32Host(e.target.value);
            try { localStorage.setItem('fsnav-esp32-host', e.target.value); } catch { /* ignore */ }
          }}
        />
        <button
          className="drawerRow" type="button" aria-pressed={esp32On}
          onClick={() => {
            const next = !esp32On;
            setEsp32On(next);
            try { localStorage.setItem('fsnav-esp32-on', next ? '1' : '0'); } catch { /* ignore */ }
            if (next) toast('Sending live map to ESP32 display');
          }}
        >
          <Icon n="ar" /><span>Send map to ESP32</span><span className="drawerState">{esp32On ? 'On' : 'Off'}</span>
        </button>
        <div className="drawerLabel">Bluetooth HUD</div>
        <button
          className="drawerRow" type="button" aria-pressed={bleOn || bleBusy}
          onClick={toggleBle}
        >
          <Icon n="ar" /><span>BikeNav-HUD display</span><span className="drawerState">{bleStateLabel}</span>
        </button>
        <div className="drawerHint" role="status" aria-live="polite">
          {bleStatus.message || 'Pairs directly with the ESP32 display over Bluetooth LE — no Wi-Fi needed.'}
        </div>
        <div className="drawerFoot">Map data © OpenStreetMap contributors · CARTO · Esri</div>
      </aside>

      <header ref={searchCardRef} className="card searchCard">
        <div className="titleRow">
          <button className="locBtn menuBtn" type="button" aria-label="Open menu" aria-expanded={drawerOpen} onClick={() => setDrawerOpen(true)}><svg viewBox="0 0 24 24"><use href="#i-menu" /></svg></button>
          {!pointsDest ? (
          <div className="field titleSearch">
            <label className="srOnly" htmlFor="toInput">To destination</label>
            <span className="fIco" aria-hidden="true"><svg viewBox="0 0 24 24"><use href="#i-search" /></svg></span>
            <input
              id="toInput"
              ref={toInputRef} className="fieldInput" type="text" placeholder={tr.search} autoComplete="off" enterKeyHint="go"
              value={toText}
              onChange={(e) => onFieldChange('to', e.target.value)}
              onFocus={() => { if (toText.trim().length >= 3) runSearch('to'); }}
              onBlur={() => setTimeout(() => setSuggTo(emptySugg()), 180)}
              onKeyDown={onFieldKey('to')}
            />
            {toText.trim() && (
              <button className="clearBtn" type="button" tabIndex={-1} aria-label="Clear destination" onClick={() => { clearDest(); toInputRef.current?.focus(); }}>
                <svg viewBox="0 0 24 24"><use href="#i-x" /></svg>
              </button>
            )}
          </div>
        ) : (
          <div className="abCard">
            <div className="abRail" aria-hidden="true"><span className="abDot" /><span className="abDash" /><span className="abPin"><svg viewBox="0 0 24 24"><use href="#i-pin" /></svg></span></div>
            <div className="abFields">
              <div className="field">
                <label className="srOnly" htmlFor="fromInput">From</label>
                <input
                  id="fromInput" ref={fromInputRef} className="abInput" type="text" aria-label="From" placeholder={tr.myLoc} autoComplete="off" enterKeyHint="next"
                  value={customStart ? fromText : hasLoc ? tr.currentLoc : tr.noLoc}
                  onChange={(e) => { if (!customStart) { setCustomStart(true); customStartRef.current = true; } onFieldChange('from', e.target.value); }}
                  onFocus={() => { if (customStart && fromText.trim().length >= 3) runSearch('from'); }}
                  onBlur={() => setTimeout(() => setSuggFrom(emptySugg()), 180)}
                  onKeyDown={onFieldKey('from')}
                />
              </div>
              <div className="field">
                <label className="srOnly" htmlFor="toInput">To destination</label>
                <input
                  id="toInput" ref={toInputRef} className="abInput" type="text" aria-label="To destination" placeholder={tr.search} autoComplete="off" enterKeyHint="go"
                  value={toText}
                  onChange={(e) => onFieldChange('to', e.target.value)}
                  onFocus={() => { if (toText.trim().length >= 3) runSearch('to'); }}
                  onBlur={() => setTimeout(() => setSuggTo(emptySugg()), 180)}
                  onKeyDown={onFieldKey('to')}
                />
              </div>
            </div>
            <button className="abSwap" type="button" aria-label="Swap start and destination" onClick={swapPoints}><svg viewBox="0 0 24 24"><use href="#i-swap" /></svg></button>
          </div>
        )}
        </div>
        <div className="acc searchAcc">
          <div className="accInner">
            {customStart && !pointsDest && (
            <div className="fieldRow simpleFrom">
              <div className="field fromField">
                <label className="srOnly" htmlFor="fromInput">From</label>
                <span className="fIco" aria-hidden="true"><svg viewBox="0 0 24 24"><use href="#i-locate" /></svg></span>
                <input
                  ref={fromInputRef} className="fieldInput" type="text" placeholder={tr.myLoc} autoComplete="off" enterKeyHint="next"
                  value={fromText}
                  onChange={(e) => onFieldChange('from', e.target.value)}
                  onFocus={() => { if (fromText.trim().length >= 3) runSearch('from'); }}
                  onBlur={() => setTimeout(() => setSuggFrom(emptySugg()), 180)}
                  onKeyDown={onFieldKey('from')}
                />
                {fromText.trim() && (
                  <button className="clearBtn" type="button" tabIndex={-1} aria-label="Clear from" onClick={() => { setFromText(''); R.current.from = null; setSuggFrom(emptySugg()); fromInputRef.current?.focus(); }}>
                    <svg viewBox="0 0 24 24"><use href="#i-x" /></svg>
                  </button>
                )}
              </div>
              <button
                className="swapBtn" type="button" title="Swap"
                onClick={() => {
                  const a = R.current.from, b = R.current.to;
                  R.current.from = b; R.current.to = a;
                  const ft = fromText, tt = toText;
                  setFromText(tt); setToText(ft);
                  if (a) setMarker('b', [a.lon, a.lat], a.label);
                  if (b) setMarker('a', [b.lon, b.lat], b.label);
                }}
              >
                <svg viewBox="0 0 24 24"><use href="#i-swap" /></svg>
              </button>
            </div>
          )}
          </div>
        </div>
                {suggBox('from', suggFrom, fromSuggRef)}
        {suggBox('to', suggTo, toSuggRef)}
      </header>

      <div id="poiBar" ref={poiBarRef}>
        {Object.entries(POI_DEFS).map(([cat, def]) => (
          <button
            key={cat}
            className={`poiChip${poiCats[cat] ? ' on' : ''}`}
            type="button"
            onClick={(e) => {
              const next = { ...poiCats, [cat]: !poiCats[cat] };
              setPoiCats(next);
              R.current.poiCats = next;
              const chip = e.currentTarget;
              chip.classList.remove('chip-pop'); void chip.offsetWidth; chip.classList.add('chip-pop');
              setTimeout(() => fetchPois(), 0);
            }}
          >
            <Icon n={def.icon} />{def.label}
          </button>
        ))}
        <button
          className="poiChip mode" type="button"
          onClick={() => {
            const nextMode = poiMode === 'near' ? 'route' : 'near';
            setPoiMode(nextMode);
            R.current.poiMode = nextMode;
            setTimeout(() => fetchPois(), 0);
          }}
        >
          <Icon n={poiMode === 'near' ? 'locate' : 'alt'} /><span>{poiMode === 'near' ? 'Near me' : 'Along route'}</span>
        </button>
              </div>

      {pinMode && (
        <div className="pinPicker">
          <div className="pinCenter"><svg viewBox="0 0 24 24"><use href="#i-pin" /></svg></div>
          <div className="pinBar card">
            <div className="pinLabel">{pinLabel}</div>
            <button
              className="pinUse" type="button"
              onClick={() => {
                const p = pinPlaceRef.current; if (!p) return;
                const dest: PlacePoint = { lon: p.lon, lat: p.lat, label: p.label, title: (p.label || 'Dropped pin').split(',')[0] };
                R.current.to = dest;
                setToText(dest.title);
                setMarker('b', [dest.lon, dest.lat], dest.label);
                applyPinMode(false);
                enterPoints(dest);
              }}
            >
              Use this point as destination
            </button>
            <div className="pinRow">
              <button
                type="button"
                onClick={() => {
                  const c = mapRef.current?.getCenter();
                  if (c) saveHome(c.lng, c.lat, pinPlaceRef.current?.label || 'Home');
                }}
              >
                <Icon n="home" />Save as Home
              </button>
              <button
                type="button"
                onClick={() => {
                  const c = mapRef.current?.getCenter();
                  if (c) savePin(c.lng, c.lat, pinPlaceRef.current?.label || 'Saved pin');
                }}
              >
                <Icon n="pin" />Save pin
              </button>
              <button type="button" onClick={() => applyPinMode(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {routeDatas.length === 0 && !nav && !pointsDest && (
        <section ref={greetRef} className="card greetSheet">
          <span className="greetHandle" aria-hidden="true"><span className="handleBar" /></span>
          <button className={`locBtn floatLocate${hasLoc ? ' on' : ''}`} type="button" aria-label="My location" aria-pressed={hasLoc} onClick={locate}><Icon n="locate" /></button>
          <div className="greetHead">
            <div className="greetMain">
              <div className="greetHi">{tr.hi}, {riderName.trim() || 'Maxy'}</div>
              <div className="greetSub">{hasLoc ? tr.ready : tr.locating}</div>
            </div>
            <div className="wxPill" aria-label={weather.temp != null ? `Temperature ${weather.temp} degrees` : 'Temperature unavailable'}>
              <Icon n={weather.code >= 51 ? 'rain' : weather.code >= 1 ? 'cloud' : 'sun'} /><span>{weather.temp != null ? `${weather.temp}°C` : '--°'}</span>
            </div>
          </div>
          {locDenied && !hasLoc && (
            <div className="installHint locAlert">
              <span><b>Location is off for this site.</b> Settings → Privacy &amp; Security → Location Services → Safari Websites → darling-palmier-1d5783.netlify.app → While Using the App. Still denied? Settings → Apps → Safari → Advanced → Website Data → delete that site, reopen MotoNav, tap locate.</span>
            </div>
          )}
          {installHint && (
            <div className="installHint">
              <span>Install MotoNav: tap <b>Share</b> → <b>Add to Home Screen</b> in Safari.</span>
              <button
                type="button" aria-label="Dismiss install tip"
                onClick={() => { setInstallHint(false); try { localStorage.setItem('fsnav-install-hint', '1'); } catch { /* ignore */ } }}
              >
                <svg viewBox="0 0 24 24"><use href="#i-x" /></svg>
              </button>
            </div>
          )}
          <button
            className="planBtn homePlanBtn" type="button" disabled={routeLoading}
            onClick={() => { void planRide(); }}
          >
            {routeLoading ? <><span className="spin" />Finding route…</> : <><Icon n="nav" />{tr.plan}</>}
          </button>
        </section>
      )}

      {pointsDest && routeDatas.length === 0 && !nav && (
        <section className="card greetSheet pointsSheet">
          <span className="greetHandle" aria-hidden="true"><span className="handleBar" /></span>
          <button className={`locBtn floatLocate${hasLoc ? ' on' : ''}`} type="button" aria-label="My location" aria-pressed={hasLoc} onClick={locate}><Icon n="locate" /></button>
          <div className="pointsTitle">{selModeName}</div>
          <div className="modeTimes" role="group" aria-label="Travel mode">
            {modeOpts.map((opt) => (
              <button
                key={opt.mode} type="button"
                className={`modeTime${opt.mode === selMode ? ' sel' : ''}`}
                aria-pressed={opt.mode === selMode}
                disabled={pointsLoading || !opt.raw}
                onClick={() => setSelMode(opt.mode)}
              >
                <span className="mtTop"><Icon n={opt.mode === 'car' ? 'car' : opt.mode === 'bike' ? 'bike' : 'walk'} /><span>{pointsLoading ? '…' : opt.raw && opt.dur != null ? fmtShort(opt.dur) : '—'}</span></span>
              </button>
            ))}
            {modeOpts.length === 0 && <div className="modeTime"><span className="mtTop">…</span></div>}
          </div>
          <div className="pointsActions">
            <button className="roundAct" type="button" disabled={!selOpt?.raw} onClick={() => applySelectedMode(false)}>
              <span className="raIco"><Icon n="alt" /></span><span>{tr.directions}</span>
            </button>
            <button className="roundAct" type="button" disabled={!selOpt?.raw} onClick={() => applySelectedMode(true)}>
              <span className="raIco filled"><Icon n="nav" /></span><span>{tr.startBtn}</span>
            </button>
            <button className="roundAct" type="button" disabled={!selOpt?.raw} onClick={() => { void sharePoints(); }}>
              <span className="raIco"><Icon n="share" /></span><span>{tr.shareBtn}</span>
            </button>
          </div>
          {!hasLoc && !customStart && (
            <div className="pointsNoLoc">
              <span>{tr.noLoc}</span>
              <button className="planAltStart" type="button" onClick={toggleCustomStart}><Icon n="swap" />Different start point</button>
            </div>
          )}
        </section>
      )}

      {routeDatas.length > 0 && route && (
        <section ref={sheetRef} className="card sheet">
          <button
            className="handleBtn" type="button"
            onPointerDown={onHandlePointerDown}
            onPointerMove={onHandlePointerMove}
            onPointerUp={onHandlePointerEnd}
            onPointerCancel={onHandlePointerEnd}
            onClick={onHandleClick}
          >
            <span className="handleBar" /><span>{sheetCollapsed ? 'Show steps ▴' : 'Hide steps ▾'}</span>
          </button>
          <div className="summary">
            <span className="eta">{fmtDur(route.duration)}</span>
            <span className="distEta">{fmtDist(route.distance)} · arrives {arrivalTime(route.duration)}</span>
          </div>
          {R.current.to && <div className="toLine">To: {R.current.to.label}</div>}
          {routeDatas.length > 1 && (
            <div className="routeList">
              {routeDatas.map((d, i) => (
                <button
                  key={i} type="button"
                  className={`routeCard${i === primaryIdx ? ' active' : ''}`}
                  onClick={() => { if (i !== primaryIdx && R.current.rawRoutes) showRoute(R.current.rawRoutes, i); }}
                >
                  <span className="rcDur">
                    {fmtDur(d.duration)}
                    {i === fastestIdx && <span className="rcBadge">Fastest</span>}
                    {i !== fastestIdx && i === shortestIdx && <span className="rcBadge">Shortest</span>}
                  </span>
                  <span className="rcMeta">{fmtDist(d.distance)}</span>
                  {viaNameOf(d) && <span className="rcVia">{viaNameOf(d)}</span>}
                </button>
              ))}
            </div>
          )}
          <div className="btnRow">
            <button
              className={`actBtn primary${nav ? ' on' : ''}`} type="button"
              onClick={() => (nav ? setNavFalse() : setNavTrue())}
            >
              {nav ? <><Icon n="stop" />Stop</> : <><Icon n="play" />Start ride</>}
            </button>
            <button
              className={`actBtn${demo ? ' on' : ''}`} type="button"
              onClick={() => { if (demo) { stopDemo(); setNavFalse(); } else startDemo(); }}
            >
              {demo ? <><Icon n="stop" />Stop demo</> : <><Icon n="demo" />Demo drive</>}
            </button>
            <button className={`actBtn extra-btn${ar ? ' armed' : ''}`} type="button" onClick={toggleAr}>
              <Icon n="ar" />{ar ? 'Map cam' : 'AR cam'}
            </button>
            <button className="actBtn" type="button" onClick={() => { void shareRoute(); }}>
              <Icon n="share" />Share path
            </button>
            <button className="actBtn extra-btn" type="button" onClick={() => apiRef.current.exportWatchImage?.()}>
              <Icon n="watch" />Watch-face img
            </button>
          </div>
          <div className="acc stepsAcc">
            <div className="accInner">
              <div className="steps">
                {route.steps.map((s, i) => (
                  <div key={i} className={`step${i < progressIdx ? ' done' : ''}${i === progressIdx ? ' next' : ''}`} style={{ '--i': i } as React.CSSProperties}>
                    <span className="stepIco"><Icon n={s.key} rot={s.rot} /></span>
                    <span className="stepMain">{s.text}</span>
                    <span className="stepDist">{i === 0 ? '' : fmtDist(s.distance)}</span>
                  </div>
                ))}
              </div>
              <div className="sheetHint2">Watch-face img = static route picture for your Fastrack custom face. Live 3D view runs here on the phone.</div>
            </div>
          </div>
        </section>
      )}

      <div className={`toast${toastState.msg ? ' show' : ''}`} key={toastState.key} role="status" aria-live="polite">{toastState.msg}</div>
    </div>
  );
}
