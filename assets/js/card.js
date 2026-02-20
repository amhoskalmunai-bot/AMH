/**
 * card.js — Patient Card Rendering, Print, and PNG Download
 * Ashraff Hospital Kalmunai — AMH Patient Management System
 *
 * Renders the glassmorphism patient ID card, triggers print,
 * and exports as PNG using html2canvas.
 */

'use strict';

/**
 * Render the patient ID card into a target container.
 * Generates a QR code and populates all patient fields.
 *
 * @param {string|HTMLElement} containerEl - Target element or selector
 * @param {Object} patient - Patient session or record object
 * @param {Object} [options]
 * @param {boolean} [options.showActions] - Show print/download buttons (default true)
 * @param {boolean} [options.forPrint] - Use print-optimized markup (default false)
 * @returns {Promise<void>}
 */
async function renderPatientCard(containerEl, patient, options = {}) {
  const container = typeof containerEl === 'string'
    ? document.querySelector(containerEl)
    : containerEl;

  if (!container || !patient) return;

  const showActions = options.showActions !== false;
  const cardId = 'patient-id-card';

  // Build card HTML
  container.innerHTML = `
    <div class="patient-card" id="${cardId}" aria-label="Patient ID Card">
      <div class="patient-card__header">
        <div class="patient-card__hospital-info">
          <img src="${(()=>{const d=window.location.pathname.split('/').filter(Boolean).length;return d>1?'../'.repeat(d-1):''})()}assets/images/logo.png" alt="AMH" class="patient-card__logo"
            onerror="this.style.display='none';this.nextElementSibling.style.display='flex';">
          <div class="patient-card__logo-placeholder" aria-hidden="true" style="display:none;">🏥</div>
          <div>
            <div class="patient-card__hospital-name">Ashraff Hospital</div>
            <div class="patient-card__hospital-sub">Kalmunai, Sri Lanka</div>
          </div>
        </div>
        <span class="patient-card__badge">PATIENT ID CARD</span>
      </div>

      <div class="patient-card__body">
        <div class="patient-card__info">
          <div class="patient-card__id" aria-label="Patient ID">${sanitizeText(patient.unique_patient_id)}</div>
          <div class="patient-card__name" aria-label="Patient Name">${sanitizeText(patient.full_name)}</div>

          <div class="patient-card__details">
            <div class="patient-card__detail-row">
              <span class="patient-card__detail-label">Age / Gender</span>
              <span class="patient-card__detail-value">${sanitizeText(patient.age)} / ${sanitizeText(patient.gender)}</span>
            </div>
            <div class="patient-card__detail-row">
              <span class="patient-card__detail-label">NIC</span>
              <span class="patient-card__detail-value">${sanitizeText(patient.nic_number)}</span>
            </div>
            <div class="patient-card__detail-row">
              <span class="patient-card__detail-label">Phone</span>
              <span class="patient-card__detail-value">${sanitizeText(patient.phone_number)}</span>
            </div>
            <div class="patient-card__detail-row">
              <span class="patient-card__detail-label">Registered</span>
              <span class="patient-card__detail-value">${formatDate(patient.created_at)}</span>
            </div>
          </div>
        </div>

        <div class="patient-card__qr" aria-label="QR Code">
          <div class="patient-card__qr-box" id="card-qr-container"></div>
          <span class="patient-card__qr-label">Scan to Verify</span>
        </div>
      </div>

      <div class="patient-card__footer">
        <span class="patient-card__footer-text">Ashraff Hospital Kalmunai</span>
        <span class="patient-card__footer-id">${sanitizeText(patient.unique_patient_id)}</span>
      </div>
    </div>

    ${showActions ? `
    <div class="patient-card__actions" role="group" aria-label="Card actions">
      <button
        class="btn btn--outline-primary"
        id="print-card-btn"
        aria-label="Print patient card"
        type="button"
      >
        🖨️ Print Card
      </button>
      <button
        class="btn btn--primary"
        id="download-card-btn"
        aria-label="Download patient card as PNG"
        type="button"
      >
        ⬇️ Download PNG
      </button>
    </div>
    ` : ''}
  `;

  // Generate QR code
  const qrContainer = container.querySelector('#card-qr-container');
  if (qrContainer) {
    await generateQRCode(qrContainer, patient.unique_patient_id, {
      width: 120,
      colorDark: '#1A3C6E',
      colorLight: '#FFFFFF',
      errorCorrectionLevel: 'M',
    });
  }

  // Attach action handlers
  if (showActions) {
    const printBtn = container.querySelector('#print-card-btn');
    const downloadBtn = container.querySelector('#download-card-btn');

    if (printBtn) {
      printBtn.addEventListener('click', () => printPatientCard(patient.unique_patient_id));
    }

    if (downloadBtn) {
      downloadBtn.addEventListener('click', () => downloadPatientCardAsPNG(patient));
    }
  }
}

/**
 * Trigger the browser print dialog for the patient card.
 * Uses print.css media query to show only the card.
 * @param {string} patientId - For the document title
 */
function printPatientCard(patientId) {
  const originalTitle = document.title;
  document.title = `Patient Card — ${patientId}`;

  // Create or update the print-target wrapper
  let printWrapper = document.getElementById('print-target-wrapper');
  const cardEl = document.getElementById('patient-id-card');

  if (!cardEl) {
    Toast.error('Print Error', 'Patient card not rendered.');
    return;
  }

  if (!printWrapper) {
    printWrapper = document.createElement('div');
    printWrapper.id = 'print-target-wrapper';
    document.body.appendChild(printWrapper);
  }

  // Clone the card into the print wrapper
  const cloned = cardEl.cloneNode(true);
  cloned.id = 'print-target';
  printWrapper.innerHTML = '';
  printWrapper.appendChild(cloned);

  window.print();

  // Restore title after print dialog closes
  setTimeout(() => {
    document.title = originalTitle;
  }, 500);
}

/**
 * Download the patient card as PNG using pure Canvas 2D API.
 * Uses generateQRDataURL() from qr.js for a clean, untainted QR image.
 * Logo is loaded via FileReader/fetch to avoid canvas taint on file:// protocol.
 * @param {Object} patient - Patient data object
 * @returns {Promise<void>}
 */
async function downloadPatientCardAsPNG(patient) {
  const downloadBtn = document.getElementById('download-card-btn');
  if (downloadBtn) { downloadBtn.textContent = '⏳ Generating…'; downloadBtn.disabled = true; }

  // ── Helper: get logo from the already-loaded DOM img ──
  // renderPatientCard() puts a .patient-card__logo img in the DOM.
  // It's loaded from the same origin (../assets/images/logo.png) so drawing
  // it onto our output canvas does NOT taint it — toDataURL() will work fine.
  function getLogoImg() {
    return new Promise(resolve => {
      const domImg = document.querySelector('.patient-card__logo');
      if (domImg && domImg.complete && domImg.naturalWidth > 0) {
        resolve(domImg);
        return;
      }
      if (domImg && !domImg.complete) {
        domImg.onload  = () => resolve(domImg);
        domImg.onerror = () => resolve(null);
        return;
      }
      resolve(null);
    });
  }

  // ── Helper: load an Image from a data URL ──
  function loadImage(src) {
    return new Promise(resolve => {
      if (!src) { resolve(null); return; }
      const img = new Image();
      img.onload  = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  // ── Helper: rounded rect path ──────────────────────────────
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  try {
    const pid    = String(patient.unique_patient_id || '');
    const name   = String(patient.full_name || '');
    const age    = String(patient.age || '');
    const gender = String(patient.gender || '');
    const nic    = String(patient.nic_number || 'Not provided');
    const phone  = String(patient.phone_number || '');
    const reg    = patient.created_at ? formatDate(patient.created_at) : '';

    // Kick off both async tasks in parallel
    const logoImgPromise   = getLogoImg();
    const qrDataURLPromise = (typeof generateQRDataURL === 'function')
      ? generateQRDataURL(pid, 240).catch(() => null)
      : Promise.resolve(null);

    // ── Canvas dimensions ────────────────────────────────────
    const S       = 2;
    const CW      = 520 * S;
    const PAD     = 24 * S;
    const HDR_H   = 72 * S;
    const FTR_H   = 40 * S;
    const BODY_H  = 210 * S;
    const CH      = HDR_H + BODY_H + FTR_H;
    const QR_SIZE = 120 * S;
    const INFO_W  = CW - PAD * 2 - QR_SIZE - 20 * S;

    const canvas  = document.createElement('canvas');
    canvas.width  = CW;
    canvas.height = CH;
    const ctx     = canvas.getContext('2d');

    // Wait for both assets
    const [logoImg, qrDataURL] = await Promise.all([logoImgPromise, qrDataURLPromise]);
    const qrImg                = await loadImage(qrDataURL);

    // ── Card background ──────────────────────────────────────
    roundRect(ctx, 0, 0, CW, CH, 14 * S);
    ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.strokeStyle = 'rgba(26,60,110,0.15)'; ctx.lineWidth = 2 * S; ctx.stroke();

    // Clip card shape
    ctx.save();
    roundRect(ctx, 0, 0, CW, CH, 14 * S);
    ctx.clip();

    // ── Header gradient ──────────────────────────────────────
    const hdrGrad = ctx.createLinearGradient(0, 0, CW, HDR_H);
    hdrGrad.addColorStop(0, '#1A3C6E');
    hdrGrad.addColorStop(1, '#2a5298');
    ctx.fillStyle = hdrGrad;
    ctx.fillRect(0, 0, CW, HDR_H);

    // Logo box
    const LOGO_BOX = 40 * S;
    const LOGO_X   = PAD;
    const LOGO_Y   = (HDR_H - LOGO_BOX) / 2;
    ctx.fillStyle  = 'rgba(255,255,255,0.18)';
    roundRect(ctx, LOGO_X, LOGO_Y, LOGO_BOX, LOGO_BOX, 8 * S);
    ctx.fill();

    if (logoImg && logoImg.naturalWidth > 0) {
      ctx.save();
      roundRect(ctx, LOGO_X + 3*S, LOGO_Y + 3*S, LOGO_BOX - 6*S, LOGO_BOX - 6*S, 5*S);
      ctx.clip();
      ctx.drawImage(logoImg, LOGO_X + 3*S, LOGO_Y + 3*S, LOGO_BOX - 6*S, LOGO_BOX - 6*S);
      ctx.restore();
    } else {
      ctx.font = `${20*S}px Arial`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fff';
      ctx.fillText('🏥', LOGO_X + LOGO_BOX/2, LOGO_Y + LOGO_BOX/2);
    }

    // Hospital name
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${13*S}px Arial`;
    ctx.fillText('ASHRAFF MEMORIAL HOSPITAL', PAD + LOGO_BOX + 10*S, HDR_H/2 - 2*S);
    ctx.fillStyle = 'rgba(255,255,255,0.7)'; ctx.font = `${10*S}px Arial`;
    ctx.fillText('Patient Identity Card · Kalmunai', PAD + LOGO_BOX + 10*S, HDR_H/2 + 12*S);

    // Badge pill
    const BADGE_TEXT = 'PATIENT ID CARD';
    ctx.font = `bold ${9*S}px Arial`;
    const bw = ctx.measureText(BADGE_TEXT).width + 18*S, bh = 22*S;
    const bx = CW - PAD - bw, by = (HDR_H - bh) / 2;
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    roundRect(ctx, bx, by, bw, bh, 11*S); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(BADGE_TEXT, bx + bw/2, by + bh/2);

    // ── Body background ──────────────────────────────────────
    ctx.fillStyle = '#f8fafc'; ctx.fillRect(0, HDR_H, CW, BODY_H);

    // Diagonal watermark
    ctx.save();
    ctx.translate(CW/2, HDR_H + BODY_H/2); ctx.rotate(-35 * Math.PI/180);
    ctx.font = `bold ${11*S}px Arial`; ctx.fillStyle = 'rgba(26,60,110,0.045)';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('ASHRAFF MEMORIAL HOSPITAL KALMUNAI', 0, 0);
    ctx.restore();

    // ── Patient ID pill ───────────────────────────────────────
    const PID_Y = HDR_H + 20*S, PID_H = 36*S;
    ctx.fillStyle = '#EEF2FF';
    roundRect(ctx, PAD, PID_Y, CW - PAD*2, PID_H, 8*S); ctx.fill();
    ctx.fillStyle = '#666'; ctx.font = `${8*S}px Arial`;
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillText('PATIENT ID', PAD + 10*S, PID_Y + 12*S);
    ctx.fillStyle = '#1A3C6E'; ctx.font = `bold ${16*S}px 'Courier New', monospace`;
    ctx.fillText(pid, PAD + 10*S, PID_Y + PID_H - 8*S);

    // AMH tag
    const TAG_TEXT = 'AMH'; ctx.font = `bold ${9*S}px Arial`;
    const tw = ctx.measureText(TAG_TEXT).width + 14*S;
    const tx = CW - PAD - tw - 4*S, ty = PID_Y + (PID_H - 20*S)/2;
    ctx.fillStyle = '#C7D2FE';
    roundRect(ctx, tx, ty, tw, 20*S, 5*S); ctx.fill();
    ctx.fillStyle = '#1A3C6E'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(TAG_TEXT, tx + tw/2, ty + 10*S);

    // ── Info rows ─────────────────────────────────────────────
    const INFO_X = PAD, INFO_Y = PID_Y + PID_H + 16*S, ROW_H = 30*S, LBL_W = 90*S;
    const rows = [
      ['Full Name',    name],
      ['Age / Gender', `${age} / ${gender}`],
      ['NIC',          nic],
      ['Phone',        phone],
      ['Registered',   reg],
    ];
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    rows.forEach(([label, value], i) => {
      const ry = INFO_Y + i * ROW_H;
      if (i % 2 === 0) {
        ctx.fillStyle = 'rgba(26,60,110,0.025)';
        ctx.fillRect(INFO_X, ry, INFO_W, ROW_H);
      }
      ctx.fillStyle = '#888'; ctx.font = `${9*S}px Arial`;
      ctx.fillText(label, INFO_X + 6*S, ry + 13*S);
      ctx.fillStyle = '#111'; ctx.font = `bold ${11*S}px Arial`;
      let val = value;
      while (val.length > 1 && ctx.measureText(val).width > INFO_W - LBL_W - 8*S) val = val.slice(0,-1);
      if (val !== value) val += '…';
      ctx.fillText(val, INFO_X + LBL_W, ry + 13*S);
    });

    // ── QR code ───────────────────────────────────────────────
    const QR_X = CW - PAD - QR_SIZE, QR_Y = PID_Y + PID_H + 16*S;
    ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#dde3f5'; ctx.lineWidth = 1.5*S;
    roundRect(ctx, QR_X, QR_Y, QR_SIZE, QR_SIZE, 8*S); ctx.fill(); ctx.stroke();

    if (qrImg && qrImg.naturalWidth > 0) {
      ctx.drawImage(qrImg, QR_X + 4*S, QR_Y + 4*S, QR_SIZE - 8*S, QR_SIZE - 8*S);
    } else {
      // Fallback: text placeholder
      ctx.fillStyle = '#1A3C6E'; ctx.font = `bold ${8*S}px Arial`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('QR CODE', QR_X + QR_SIZE/2, QR_Y + QR_SIZE/2 - 6*S);
      ctx.font = `${7*S}px Arial`; ctx.fillStyle = '#555';
      ctx.fillText(pid, QR_X + QR_SIZE/2, QR_Y + QR_SIZE/2 + 8*S);
    }

    // "Scan to Verify" label
    ctx.fillStyle = '#999'; ctx.font = `${8*S}px Arial`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.fillText('Scan to Verify', QR_X + QR_SIZE/2, QR_Y + QR_SIZE + 12*S);

    // ── Footer gradient ───────────────────────────────────────
    const ftrGrad = ctx.createLinearGradient(0, CH - FTR_H, CW, CH);
    ftrGrad.addColorStop(0, '#1A3C6E'); ftrGrad.addColorStop(1, '#0e7eb5');
    ctx.fillStyle = ftrGrad; ctx.fillRect(0, CH - FTR_H, CW, FTR_H);
    ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.font = `${9*S}px Arial`;
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText('Ashraff Memorial Hospital · Tel: 067-2222222', PAD, CH - FTR_H/2);
    ctx.fillStyle = '#ffffff'; ctx.font = `bold ${9*S}px 'Courier New', monospace`;
    ctx.textAlign = 'right';
    ctx.fillText(pid, CW - PAD, CH - FTR_H/2);

    ctx.restore(); // end card clip

    // ── Trigger download ──────────────────────────────────────
    const link    = document.createElement('a');
    link.download = `AMH-Card-${pid}.png`;
    link.href     = canvas.toDataURL('image/png', 1.0);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    Toast.success('Download Complete', `Card saved as AMH-Card-${pid}.png`);

  } catch (err) {
    console.error('Card download failed:', err);
    Toast.error('Download Failed', err.message || 'Could not generate card image.');
  } finally {
    if (downloadBtn) { downloadBtn.textContent = '⬇️ Download PNG'; downloadBtn.disabled = false; }
  }
}

/**
 * Render a compact card preview (no actions) for admin view.
 * @param {string|HTMLElement} containerEl
 * @param {Object} patient
 * @returns {Promise<void>}
 */
async function renderPatientCardPreview(containerEl, patient) {
  await renderPatientCard(containerEl, patient, { showActions: false });
}

/**
 * Render a full card with a "Welcome" banner for new registrations.
 * @param {string|HTMLElement} containerEl
 * @param {Object} patient
 * @returns {Promise<void>}
 */
async function renderNewPatientCard(containerEl, patient) {
  const container = typeof containerEl === 'string'
    ? document.querySelector(containerEl)
    : containerEl;
  if (!container) return;

  // Insert welcome banner before the card
  const banner = document.createElement('div');
  banner.className = 'alert alert--success mb-6';
  banner.innerHTML = `
    <span class="alert__icon">🎉</span>
    <div class="alert__content">
      <div class="alert__title">Registration Successful!</div>
      <div class="alert__text">
        Your Patient ID is <strong>${sanitizeText(patient.unique_patient_id)}</strong>.
        Please save this ID — you'll need it to log in. Print or download your card below.
      </div>
    </div>
  `;

  container.appendChild(banner);

  // Render the card
  const cardWrapper = document.createElement('div');
  container.appendChild(cardWrapper);
  await renderPatientCard(cardWrapper, patient, { showActions: true });
}
