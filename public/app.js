(() => {
  const appEl = document.getElementById('app');
  const toastEl = document.getElementById('toast');
  const floatingNotesEl = document.getElementById('floating-notes');
  const lightboxEl = document.getElementById('lightbox');
  const lightboxImg = document.getElementById('lightbox-img');
  const lightboxCounter = document.getElementById('lightbox-counter');
  const lightboxClose = document.getElementById('lightbox-close');
  const lightboxPrev = document.getElementById('lightbox-prev');
  const lightboxNext = document.getElementById('lightbox-next');
  const shareModalEl = document.getElementById('share-modal');
  const shareModalClose = document.getElementById('share-modal-close');
  const shareCanvas = document.getElementById('share-card-canvas');
  const btnDownloadCard = document.getElementById('btn-download-card');
  const btnCopyModalLink = document.getElementById('btn-copy-modal-link');

  let currentShareMsg = null;

  const MAX_MESSAGE_LEN = 5000;
  const MAX_PHOTOS = 6;

  let activeAudio = null;
  let activeYtPlayer = null;
  let activeYtVideoId = '';
  let activeYtReady = false;
  let activeYtPlaying = false;
  let activeYtError = false;
  let ytProgressTimer = null;
  let ytUiListeners = null;
  let countdownTimer = null;
  let toastTimer = null;
  let notesInterval = null;
  let navigatedInsideApp = false;
  let justCreatedMsg = null;

  // Lightbox gallery state
  let lbPhotos = [];
  let lbIndex = 0;

  // --- YouTube IFrame API readiness helper ---
  let ytApiReadyPromise = null;
  function whenYouTubeReady() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (ytApiReadyPromise) return ytApiReadyPromise;
    ytApiReadyPromise = new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (typeof prev === 'function') prev();
        resolve();
      };
      const poll = setInterval(() => {
        if (window.YT && window.YT.Player) {
          clearInterval(poll);
          resolve();
        }
      }, 150);
    });
    return ytApiReadyPromise;
  }

  function destroyYtPlayer() {
    if (ytProgressTimer) {
      clearInterval(ytProgressTimer);
      ytProgressTimer = null;
    }
    ytUiListeners = null;
    activeYtVideoId = '';
    activeYtReady = false;
    activeYtPlaying = false;
    activeYtError = false;
    if (activeYtPlayer) {
      try {
        activeYtPlayer.destroy();
      } catch {
        // ignore
      }
      activeYtPlayer = null;
    }
    const host = document.getElementById('yt-player-host');
    if (host) host.innerHTML = '';
  }

  // Start YouTube playback immediately inside a user click gesture (prevents autoplay block & "Memuat" hang)
  function startYouTubeNow(videoId) {
    if (!videoId) return;
    if (activeYtPlayer && activeYtVideoId === videoId && !activeYtError) {
      if (activeYtReady && typeof activeYtPlayer.playVideo === 'function') {
        activeYtPlayer.unMute();
        activeYtPlayer.setVolume(100);
        activeYtPlayer.playVideo();
      }
      return;
    }
    destroyYtPlayer();
    activeYtVideoId = videoId;

    whenYouTubeReady().then(() => {
      if (activeYtVideoId !== videoId) return;
      const host = document.getElementById('yt-player-host');
      if (!host) return;
      host.innerHTML = '<div id="yt-player-node"></div>';

      activeYtPlayer = new window.YT.Player('yt-player-node', {
        height: '200',
        width: '200',
        videoId,
        playerVars: {
          autoplay: 1,
          controls: 0,
          disablekb: 1,
          enablejsapi: 1,
          fs: 0,
          origin: window.location.origin,
          playsinline: 1,
          rel: 0,
        },
        events: {
          onReady: (ev) => {
            activeYtReady = true;
            ev.target.unMute();
            ev.target.setVolume(100);
            ev.target.playVideo();
            if (ytUiListeners?.onReady) ytUiListeners.onReady(ev.target);
          },
          onStateChange: (ev) => {
            if (ev.data === window.YT.PlayerState.PLAYING) {
              activeYtPlaying = true;
              if (ytUiListeners?.onState) ytUiListeners.onState(true, ev.target);
            } else if (ev.data === window.YT.PlayerState.PAUSED) {
              activeYtPlaying = false;
              if (ytUiListeners?.onState) ytUiListeners.onState(false, ev.target);
            } else if (ev.data === window.YT.PlayerState.ENDED) {
              ev.target.seekTo(0, true);
              ev.target.playVideo();
            }
          },
          onError: () => {
            activeYtError = true;
            if (ytUiListeners?.onError) ytUiListeners.onError();
          },
        },
      });
    });
  }

  // --- Utilities ---
  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getMessagePhotos(msg) {
    if (Array.isArray(msg?.photos) && msg.photos.length > 0) {
      return msg.photos.filter(Boolean);
    }
    if (msg?.photoUrl) return [msg.photoUrl];
    return [];
  }

  function showToast(text) {
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2800);
  }

  function stopAudio() {
    if (activeAudio) {
      activeAudio.pause();
      activeAudio.src = '';
      activeAudio = null;
    }
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
    destroyYtPlayer();
    stopFloatingNotes();
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function formatDate(iso) {
    try {
      return new Intl.DateTimeFormat('id-ID', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(new Date(iso));
    } catch {
      return '';
    }
  }

  function formatDateTime(iso) {
    try {
      return new Intl.DateTimeFormat('id-ID', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(iso));
    } catch {
      return '';
    }
  }

  // --- Ambient Floating Notes & Sparkles ---
  function spawnFloatingNote() {
    if (!floatingNotesEl) return;
    const symbols = ['♪', '♫', '✦', '♡', '♬'];
    const el = document.createElement('span');
    el.className = 'float-note';
    el.textContent = symbols[Math.floor(Math.random() * symbols.length)];
    el.style.left = `${6 + Math.random() * 88}%`;
    el.style.fontSize = `${0.9 + Math.random() * 0.9}rem`;
    el.style.setProperty('--dur', `${7 + Math.random() * 5}s`);
    el.style.setProperty('--drift', `${(Math.random() - 0.5) * 90}px`);
    el.style.setProperty('--rot', `${(Math.random() - 0.5) * 60}deg`);
    floatingNotesEl.appendChild(el);
    setTimeout(() => el.remove(), 12500);
  }

  function startFloatingNotes(intervalMs = 900) {
    stopFloatingNotes();
    spawnFloatingNote();
    notesInterval = setInterval(spawnFloatingNote, intervalMs);
  }

  function stopFloatingNotes() {
    if (notesInterval) {
      clearInterval(notesInterval);
      notesInterval = null;
    }
  }

  function spawnHeartBurst(originEl) {
    const rect = originEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    for (let i = 0; i < 10; i++) {
      const h = document.createElement('span');
      h.className = 'heart-burst';
      h.textContent = ['♥', '✦', '♪', '♡', '☆'][i % 5];
      h.style.left = `${cx}px`;
      h.style.top = `${cy}px`;
      const angle = (Math.PI * 2 * i) / 10 + (Math.random() - 0.5) * 0.4;
      const dist = 42 + Math.random() * 52;
      h.style.setProperty('--bx', `${Math.cos(angle) * dist}px`);
      h.style.setProperty('--by', `${Math.sin(angle) * dist - 28}px`);
      document.body.appendChild(h);
      setTimeout(() => h.remove(), 950);
    }
  }

  // Cute monochrome click sparkles anywhere on the page
  function spawnCuteClickBurst(x, y, count = 5) {
    const icons = ['✦', '♡', '♪', '☆', '✿', '♫'];
    for (let i = 0; i < count; i++) {
      const el = document.createElement('span');
      el.className = 'cute-click-pop';
      el.textContent = icons[Math.floor(Math.random() * icons.length)];
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      el.style.fontSize = `${0.75 + Math.random() * 0.55}rem`;
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.6;
      const dist = 24 + Math.random() * 34;
      el.style.setProperty('--px', `${Math.cos(angle) * dist}px`);
      el.style.setProperty('--py', `${Math.sin(angle) * dist - 14}px`);
      el.style.setProperty('--pr', `${(Math.random() - 0.5) * 70}deg`);
      document.body.appendChild(el);
      setTimeout(() => el.remove(), 800);
    }
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('input, textarea')) return;
    spawnCuteClickBurst(e.clientX, e.clientY, 5);
  });

  // --- Lightbox Gallery ---
  function updateLightboxView() {
    if (!lbPhotos.length) return;
    lightboxImg.src = lbPhotos[lbIndex];
    const hasMany = lbPhotos.length > 1;
    lightboxPrev.style.display = hasMany ? 'inline-flex' : 'none';
    lightboxNext.style.display = hasMany ? 'inline-flex' : 'none';
    lightboxCounter.textContent = hasMany ? `Foto ${lbIndex + 1} dari ${lbPhotos.length}` : '';
  }

  function openLightboxGallery(photos, startIndex = 0) {
    lbPhotos = photos;
    lbIndex = startIndex;
    updateLightboxView();
    lightboxEl.classList.remove('hidden');
  }

  function closeLightbox() {
    lightboxEl.classList.add('hidden');
  }

  lightboxClose.addEventListener('click', closeLightbox);
  lightboxPrev.addEventListener('click', (e) => {
    e.stopPropagation();
    lbIndex = (lbIndex - 1 + lbPhotos.length) % lbPhotos.length;
    updateLightboxView();
  });
  lightboxNext.addEventListener('click', (e) => {
    e.stopPropagation();
    lbIndex = (lbIndex + 1) % lbPhotos.length;
    updateLightboxView();
  });
  lightboxEl.addEventListener('click', (e) => {
    if (e.target === lightboxEl) closeLightbox();
  });
  document.addEventListener('keydown', (e) => {
    if (lightboxEl.classList.contains('hidden')) return;
    if (e.key === 'Escape') closeLightbox();
    if (e.key === 'ArrowLeft' && lbPhotos.length > 1) {
      lbIndex = (lbIndex - 1 + lbPhotos.length) % lbPhotos.length;
      updateLightboxView();
    }
    if (e.key === 'ArrowRight' && lbPhotos.length > 1) {
      lbIndex = (lbIndex + 1) % lbPhotos.length;
      updateLightboxView();
    }
  });

  // --- Share Card PNG Renderer (Save to Gallery with QR Code) ---
  function drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function loadImageForCanvas(url) {
    return new Promise((resolve) => {
      if (!url) return resolve(null);
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = /^https?:\/\//i.test(url)
        ? `/api/proxy-image?url=${encodeURIComponent(url)}`
        : url;
    });
  }

  function wrapCanvasText(ctx, text, maxWidth, maxLines) {
    const paragraphs = String(text || '').split(/\r?\n/);
    const lines = [];
    let truncated = false;

    for (const para of paragraphs) {
      const words = para.trim().split(/\s+/).filter(Boolean);
      if (!words.length) {
        if (lines.length < maxLines) lines.push('');
        continue;
      }
      let current = words[0];
      for (let i = 1; i < words.length; i++) {
        const test = `${current} ${words[i]}`;
        if (ctx.measureText(test).width <= maxWidth) {
          current = test;
        } else {
          lines.push(current);
          current = words[i];
          if (lines.length >= maxLines) {
            truncated = true;
            break;
          }
        }
      }
      if (lines.length >= maxLines) {
        truncated = true;
        break;
      }
      lines.push(current);
    }

    if (lines.length > maxLines) {
      lines.length = maxLines;
      truncated = true;
    }
    if (truncated && lines.length) {
      lines[lines.length - 1] = `${lines[lines.length - 1].replace(/\.+$/, '')}...`;
    }
    return lines;
  }

  async function renderShareCardCanvas(msg) {
    if (!shareCanvas) return;
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
    const ctx = shareCanvas.getContext('2d');
    const W = shareCanvas.width; // 1200
    const H = shareCanvas.height; // 780

    ctx.clearRect(0, 0, W, H);

    // Outer subtle rounded gray frame (like screenshot)
    ctx.fillStyle = '#efefef';
    drawRoundedRect(ctx, 0, 0, W, H, 36);
    ctx.fill();

    // Inner crisp white card
    ctx.fillStyle = '#ffffff';
    drawRoundedRect(ctx, 22, 22, W - 44, H - 44, 26);
    ctx.fill();
    ctx.strokeStyle = '#e5e7eb';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Top-left: "To: <recipient>"
    ctx.fillStyle = '#71717a';
    ctx.font = '500 42px "Plus Jakarta Sans", sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText(`To: ${msg.recipient || ''}`, 60, 56, W - 260);

    // Subtle MarieNote signature top-right
    ctx.fillStyle = 'rgba(113, 113, 122, 0.6)';
    ctx.font = '600 22px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('MarieNote', W - 60, 66);
    ctx.textAlign = 'left';

    // Middle: Handwritten Reenie Beanie message
    ctx.fillStyle = '#18181b';
    ctx.font = '400 74px "Reenie Beanie", "Caveat", cursive';
    const maxTextWidth = W - 120;
    const msgLines = wrapCanvasText(ctx, msg.message || '', maxTextWidth, 4);
    const lineHeight = 82;
    const totalTextHeight = msgLines.length * lineHeight;
    let startY = 175 + Math.max(0, (345 - totalTextHeight) / 2);

    for (const line of msgLines) {
      ctx.fillText(line, 60, startY, maxTextWidth);
      startY += lineHeight;
    }

    // Horizontal divider above footer
    const dividerY = 564;
    ctx.beginPath();
    ctx.moveTo(22, dividerY);
    ctx.lineTo(W - 22, dividerY);
    ctx.strokeStyle = '#ececec';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Bottom-left: Album Artwork
    const artX = 60;
    const artY = 594;
    const artSize = 132;
    const artImg = await loadImageForCanvas(msg.song?.artwork || '');

    ctx.save();
    drawRoundedRect(ctx, artX, artY, artSize, artSize, 18);
    ctx.clip();
    if (artImg) {
      const ratio = Math.max(artSize / artImg.width, artSize / artImg.height);
      const dw = artImg.width * ratio;
      const dh = artImg.height * ratio;
      ctx.drawImage(artImg, artX + (artSize - dw) / 2, artY + (artSize - dh) / 2, dw, dh);
    } else {
      ctx.fillStyle = '#f3ece4';
      ctx.fillRect(artX, artY, artSize, artSize);
      ctx.fillStyle = '#b85d43';
      ctx.font = '600 54px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('♪', artX + artSize / 2, artY + artSize / 2);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
    }
    ctx.restore();

    // Bottom-left: Song Title & Artist
    const textX = artX + artSize + 28;
    const songMaxW = W - textX - 240;

    ctx.fillStyle = '#18181b';
    ctx.font = '700 32px "Plus Jakarta Sans", sans-serif';
    let songTitle = msg.song?.title || 'Untitled Song';
    while (songTitle.length > 4 && ctx.measureText(songTitle).width > songMaxW) {
      songTitle = `${songTitle.slice(0, -2)}…`;
    }
    ctx.fillText(songTitle, textX, artY + 26);

    ctx.fillStyle = '#71717a';
    ctx.font = '400 25px "Plus Jakarta Sans", sans-serif';
    let songArtist = msg.song?.artist || '';
    while (songArtist.length > 4 && ctx.measureText(songArtist).width > songMaxW) {
      songArtist = `${songArtist.slice(0, -2)}…`;
    }
    ctx.fillText(songArtist, textX, artY + 72);

    // Bottom-right: Real Scannable QR Code pointing to /s/:id
    const shareUrl = `${window.location.origin}/s/${msg.id}`;
    if (typeof window.qrcode === 'function') {
      const qr = window.qrcode(0, 'M');
      qr.addData(shareUrl);
      qr.make();
      const count = qr.getModuleCount();
      const qrSize = 140;
      const cell = qrSize / count;
      const qrX = W - 60 - qrSize;
      const qrY = 590;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(qrX - 6, qrY - 6, qrSize + 12, qrSize + 12);
      ctx.fillStyle = '#18181b';
      for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
          if (qr.isDark(r, c)) {
            ctx.fillRect(qrX + c * cell, qrY + r * cell, Math.ceil(cell), Math.ceil(cell));
          }
        }
      }
    }
  }

  async function openShareModal(msg) {
    currentShareMsg = msg;
    shareModalEl.classList.remove('hidden');
    await renderShareCardCanvas(msg);
  }

  function closeShareModal() {
    shareModalEl.classList.add('hidden');
  }

  shareModalClose.addEventListener('click', closeShareModal);
  shareModalEl.addEventListener('click', (e) => {
    if (e.target === shareModalEl) closeShareModal();
  });

  btnDownloadCard.addEventListener('click', () => {
    if (!currentShareMsg || !shareCanvas) return;
    const safeName = (currentShareMsg.recipient || 'surat')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const filename = `MarieNote-${safeName || 'kartu'}.png`;

    shareCanvas.toBlob(async (blob) => {
      if (!blob) {
        showToast('Gagal menyimpan gambar.');
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast('Kartu berhasil disimpan ke galeri / Downloads!');
    }, 'image/png');
  });

  btnCopyModalLink.addEventListener('click', async () => {
    if (!currentShareMsg) return;
    const shareUrl = `${window.location.origin}/s/${currentShareMsg.id}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('Link surat berhasil disalin!');
    } catch {
      showToast(shareUrl);
    }
  });

  // --- Navigation ---
  function navigate(url, keepAudio = false) {
    navigatedInsideApp = true;
    if (!keepAudio) stopAudio();
    window.history.pushState({}, '', url);
    renderRoute(keepAudio);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  document.addEventListener('click', (e) => {
    const link = e.target.closest('a[data-link]');
    if (link) {
      e.preventDefault();
      navigate(link.getAttribute('href'));
    }
  });

  window.addEventListener('popstate', () => {
    stopAudio();
    renderRoute();
  });

  // --- Multi-Photo Collage Helper ---
  function renderCardCollageHtml(photos, recipient) {
    if (!photos.length) return '';
    const shown = photos.slice(0, 4);
    const countClass = `count-${shown.length}`;
    const badge =
      photos.length > 1
        ? `<span class="collage-count-badge">📷 ${photos.length} foto memori</span>`
        : '';

    return `
      <div class="card-collage ${countClass}">
        ${shown
          .map(
            (src, i) =>
              `<img src="${escapeHtml(src)}" alt="Memori ${i + 1} untuk ${escapeHtml(recipient)}" loading="lazy" />`
          )
          .join('')}
        ${badge}
      </div>
    `;
  }

  // --- MarieNote Card Renderer ---
  function renderLetterCardHtml(msg, index = 0) {
    const themeClass = msg.theme && msg.theme !== 'classic' ? `theme-${escapeHtml(msg.theme)}` : '';
    const photos = getMessagePhotos(msg);
    const collageHtml = renderCardCollageHtml(photos, msg.recipient);

    const artHtml = msg.song?.artwork
      ? `<img class="card-art" src="${escapeHtml(msg.song.artwork)}" alt="${escapeHtml(msg.song.title)}" loading="lazy" />`
      : `<div class="card-art-fallback" aria-hidden="true">♪</div>`;

    const isLong = (msg.message || '').length > 180 || (msg.message || '').includes('\n');
    const staggerMs = Math.min(index * 70, 560);

    return `
      <article class="letter-card ${themeClass}" style="--stagger:${staggerMs}ms;" data-msg-id="${escapeHtml(msg.id)}" tabindex="0" role="button" aria-label="Baca surat untuk ${escapeHtml(msg.recipient)}">
        ${collageHtml}
        <div class="card-body">
          <div class="card-meta-row">
            <span class="recipient-pill">Untuk ${escapeHtml(msg.recipient)}</span>
            <span class="card-date">${formatDate(msg.createdAt)}</span>
          </div>
          <p class="card-excerpt">${escapeHtml(msg.message)}</p>
          ${isLong ? `<span class="read-more-hint">Baca surat lengkap &rarr;</span>` : ''}
        </div>
        <div class="card-music-strip">
          ${artHtml}
          <div class="card-song-text">
            <div class="card-song-title">${escapeHtml(msg.song?.title || 'Untitled Song')}</div>
            <div class="card-song-artist">${escapeHtml(msg.song?.artist || '')}</div>
          </div>
          <span class="card-play-badge" aria-hidden="true">▶</span>
        </div>
      </article>
    `;
  }

  // --- Minimalist Home Marquee Card Renderer (clean like screenshot) ---
  function renderMiniCardHtml(msg) {
    const themeClass = msg.theme && msg.theme !== 'classic' ? `theme-${escapeHtml(msg.theme)}` : '';
    const photosCount =
      typeof msg.photosCount === 'number' ? msg.photosCount : getMessagePhotos(msg).length;
    const artHtml = msg.song?.artwork
      ? `<img class="mini-card-art" src="${escapeHtml(msg.song.artwork)}" alt="${escapeHtml(msg.song.title)}" loading="lazy" />`
      : `<div class="card-art-fallback" style="border-radius:8px;" aria-hidden="true">♪</div>`;

    const metaBits = [];
    if (photosCount) metaBits.push(`📷 ${photosCount}`);
    if (msg.hasVoiceNote || msg.voiceNoteUrl) metaBits.push('🎙️');

    return `
      <article class="mini-card ${themeClass}" data-msg-id="${escapeHtml(msg.id)}" tabindex="0" role="button" aria-label="Buka surat untuk ${escapeHtml(msg.recipient)}">
        <div>
          <div class="mini-card-top">
            <span class="mini-card-to">To: ${escapeHtml(msg.recipient)}</span>
            ${metaBits.length ? `<span class="mini-card-meta">${metaBits.join(' · ')}</span>` : ''}
          </div>
          <p class="mini-card-msg">${escapeHtml(msg.message)}</p>
        </div>
        <div class="mini-card-song">
          ${artHtml}
          <span class="mini-card-pill" title="${escapeHtml(msg.song?.title || '')} — ${escapeHtml(msg.song?.artist || '')}">
            ${escapeHtml(msg.song?.title || 'Untitled Song')}
          </span>
        </div>
      </article>
    `;
  }

  function bindCardClicks(container) {
    container.querySelectorAll('[data-msg-id]').forEach((card) => {
      const open = () => navigate(`/s/${encodeURIComponent(card.dataset.msgId)}`);
      card.addEventListener('click', open);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      });
    });
  }

  // --- VIEW 1: HOME (Clean Minimalist Hero + 2-Row Marquee + 3 Feature Cards) ---
  async function renderHome() {
    startFloatingNotes(2200);

    appEl.innerHTML = `
      <section class="home-hero-clean">
        <span class="cute-doodle d1" aria-hidden="true">✉</span>
        <span class="cute-doodle d2" aria-hidden="true">♪</span>
        <span class="cute-doodle d3" aria-hidden="true">♡</span>
        <span class="cute-doodle d4" aria-hidden="true">☆</span>
        <h1>sampaikan perasaanmu lewat surat, foto &amp; lagu<span class="cute-cursor">|</span></h1>
        <p>Tulis pesan sepanjang yang kamu mau, selipkan foto memori &amp; pesan suara, lalu pilih lagu penuh yang mengiringi saat dibuka.</p>
        <div class="hero-actions">
          <a href="/submit" class="btn btn-primary" data-link>+ Kirim Surat</a>
          <a href="/browse" class="btn btn-outline" data-link>Cari Namamu</a>
        </div>
        <form id="home-search-form" class="search-bar home-search-slim">
          <input id="home-search-input" type="text" placeholder="Cari nama penerima atau judul lagu..." autocomplete="off" />
          <button type="submit" class="btn btn-primary btn-sm">Cari</button>
        </form>
      </section>

      <section class="marquee-wall-section" style="padding-bottom:32px;">
        <div id="letter-wall" class="marquee-stage">
          <p style="text-align:center;color:#9a8f86;padding:32px 0;">Memuat surat...</p>
        </div>
      </section>

      <section class="feature-cards-wrap">
        <a href="/submit" class="feature-card" data-link>
          <div class="feature-card-title">
            <span class="feature-card-icon">✎</span>
            <span>Kirim Surat</span>
          </div>
          <p>Pilih lagu durasi penuh, tulis pesan panjang, tambah foto memori &amp; pesan suara untuk seseorang yang berarti.</p>
        </a>

        <a href="/browse" class="feature-card" data-link>
          <div class="feature-card-title">
            <span class="feature-card-icon">⌕</span>
            <span>Cari Surat</span>
          </div>
          <p>Temukan surat yang ditulis khusus untukmu. Ketik namamu untuk membuka kenangan dan lagu pengiringnya.</p>
        </a>

        <a id="featured-detail-link" href="/browse" class="feature-card" data-link>
          <div class="feature-card-title">
            <span class="feature-card-icon">☰</span>
            <span>Detail Surat</span>
          </div>
          <p>Buka amplop 3D, dengarkan lagu penuh sambil melihat galeri polaroid memori, dan simpan kartunya ke galeri!</p>
        </a>
      </section>
    `;

    document.getElementById('home-search-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = document.getElementById('home-search-input').value.trim();
      navigate(q ? `/browse?q=${encodeURIComponent(q)}` : '/browse');
    });

    try {
      const res = await fetch('/api/messages');
      const { messages } = await res.json();
      const wall = document.getElementById('letter-wall');
      const featuredLink = document.getElementById('featured-detail-link');
      if (!wall) return;

      if (!messages || messages.length === 0) {
        wall.className = '';
        wall.innerHTML = `
          <div class="empty-state" style="max-width:600px;margin:0 auto;">
            <h3>Belum ada surat</h3>
            <p>Jadilah yang pertama menitipkan surat dan lagu di MarieNote.</p>
          </div>
        `;
        return;
      }

      if (featuredLink && messages[0]) {
        featuredLink.setAttribute('href', `/s/${encodeURIComponent(messages[0].id)}`);
      }

      const mid = Math.ceil(messages.length / 2);
      const row1 = messages.slice(0, mid);
      const row2 = messages.length > 1 ? messages.slice(mid) : messages;

      const buildMarqueeTrack = (items) => {
        const repeated = [...items, ...items, ...items, ...items].slice(
          0,
          Math.max(items.length * 2, 8)
        );
        const half = repeated.map(renderMiniCardHtml).join('');
        return half + half;
      };

      wall.innerHTML = `
        <div class="marquee-track dir-left">${buildMarqueeTrack(row1)}</div>
        <div class="marquee-track dir-right">${buildMarqueeTrack(row2)}</div>
      `;
      bindCardClicks(wall);
    } catch {
      const wall = document.getElementById('letter-wall');
      if (wall) {
        wall.className = '';
        wall.innerHTML = `<div class="empty-state"><p>Gagal memuat surat. Coba muat ulang halaman.</p></div>`;
      }
    }
  }

  // --- VIEW 2: BROWSE / SEARCH ---
  async function renderBrowse() {
    const params = new URLSearchParams(window.location.search);
    const initialQ = params.get('q') || '';

    appEl.innerHTML = `
      <section class="browse-page">
        <div class="page-header">
          <h1>Cari Surat di MarieNote</h1>
          <p>Temukan surat yang ditujukan untuk namamu, atau cari berdasarkan potongan cerita dan judul lagu.</p>
        </div>

        <div style="max-width:600px;margin:0 auto 36px;">
          <form id="browse-search-form" class="search-bar">
            <input id="browse-search-input" type="text" value="${escapeHtml(initialQ)}" placeholder="Cari nama penerima (contoh: Nadia, Dimas, oliver)..." autocomplete="off" />
            <button type="submit" class="btn btn-primary btn-sm">Cari</button>
          </form>
        </div>

        <div id="browse-results" class="masonry-wall"></div>
      </section>
    `;

    const input = document.getElementById('browse-search-input');
    const resultsEl = document.getElementById('browse-results');

    async function loadMessages(q) {
      resultsEl.className = '';
      resultsEl.innerHTML = `<p style="text-align:center;color:#9a8f86;padding:30px;">Mencari surat...</p>`;
      try {
        const res = await fetch(`/api/messages?q=${encodeURIComponent(q)}`);
        const { messages } = await res.json();
        if (!messages.length) {
          resultsEl.className = '';
          resultsEl.innerHTML = `
            <div class="empty-state">
              <h3>Belum ada surat untuk "${escapeHtml(q)}"</h3>
              <p style="margin-bottom:18px;">Mau jadi yang pertama menuliskan surat dan lagu untuknya?</p>
              <a href="/submit?to=${encodeURIComponent(q)}" class="btn btn-primary" data-link>+ Tulis Surat Sekarang</a>
            </div>
          `;
          return;
        }
        resultsEl.className = 'masonry-wall';
        resultsEl.innerHTML = messages.map((m, idx) => renderLetterCardHtml(m, idx)).join('');
        bindCardClicks(resultsEl);
      } catch {
        resultsEl.className = '';
        resultsEl.innerHTML = `<div class="empty-state"><p>Gagal memuat data.</p></div>`;
      }
    }

    let debounce;
    input.addEventListener('input', () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        const val = input.value.trim();
        const nextUrl = val ? `/browse?q=${encodeURIComponent(val)}` : '/browse';
        window.history.replaceState({}, '', nextUrl);
        loadMessages(val);
      }, 240);
    });

    document.getElementById('browse-search-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = input.value.trim();
      const nextUrl = val ? `/browse?q=${encodeURIComponent(val)}` : '/browse';
      window.history.replaceState({}, '', nextUrl);
      loadMessages(val);
    });

    loadMessages(initialQ);
  }

  // --- VIEW 3: SUBMIT / CREATE LETTER ---
  function renderSubmit() {
    const params = new URLSearchParams(window.location.search);
    const replyTo = params.get('to') || '';

    const state = {
      recipient: replyTo,
      sender: '',
      occasion: '',
      unlockAt: '',
      isPrivate: false,
      passcode: '',
      message: '',
      theme: 'classic',
      photoItems: [], // [{ file, previewUrl }]
      songMode: 'search', // 'search' | 'upload'
      song: null,
      audioFile: null,
      voiceBlob: null,
      voiceUrl: '',
      customSongTitle: '',
      customSongArtist: '',
    };

    appEl.innerHTML = `
      <section class="submit-page">
        <div class="page-header">
          <h1>Tulis Surat di MarieNote</h1>
          <p>Tulis pesan panjang, tambah hingga ${MAX_PHOTOS} foto memori, rekam pesan suara, pasang hitung mundur, dan pilih lagu durasi penuh.</p>
        </div>

        <div id="submit-content" class="submit-grid">
          <form id="create-form" class="form-card" novalidate>
            <div class="form-group">
              <label class="form-label" for="inp-recipient">
                Nama Penerima *
                <span class="muted">Maks. 60 karakter</span>
              </label>
              <input id="inp-recipient" class="form-input" type="text" maxlength="60" required placeholder="Contoh: Marie, Nadia, Raka..." value="${escapeHtml(replyTo)}" />
            </div>

            <div class="form-group">
              <label class="form-label" for="inp-message">
                Isi Surat / Pesan Panjang *
                <span id="char-count" class="muted">0 / ${MAX_MESSAGE_LEN}</span>
              </label>
              <textarea id="inp-message" class="form-textarea" maxlength="${MAX_MESSAGE_LEN}" required placeholder="Tulis pesanmu di sini... Kamu bisa menulis beberapa paragraf panjang sesuka hati."></textarea>
            </div>

            <div class="form-group">
              <label class="form-label" for="inp-song-search">
                Lagu Pengiring (Durasi Penuh) *
                <span class="muted">Berputar penuh sesuai durasi lagu</span>
              </label>
              <div class="song-mode-tabs" id="song-mode-tabs">
                <button type="button" class="song-mode-tab active" data-mode="search">Cari Lagu Penuh</button>
                <button type="button" class="song-mode-tab" data-mode="upload">Upload File Audio</button>
              </div>

              <div id="song-mode-search-panel">
                <div class="song-search-container">
                  <input id="inp-song-search" class="form-input" type="text" placeholder="Cari judul lagu atau penyanyi (contoh: Tulus Monokrom, Barasuara)..." autocomplete="off" />
                  <div id="song-results" class="song-results" style="display:none;"></div>
                </div>
                <div id="selected-song-slot"></div>
              </div>

              <div id="song-mode-upload-panel" style="display:none;">
                <div id="audio-dropzone" class="photo-dropzone" style="padding:16px;">
                  <input id="inp-audio-file" type="file" accept="audio/*" hidden />
                  <p id="audio-dropzone-text"><strong>Klik untuk pilih file lagu</strong> (MP3, M4A, WAV &middot; maks. 20MB)</p>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px;">
                  <input id="inp-custom-title" class="form-input" type="text" maxlength="100" placeholder="Judul lagu (opsional)" />
                  <input id="inp-custom-artist" class="form-input" type="text" maxlength="80" placeholder="Nama penyanyi (opsional)" />
                </div>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">
                Foto-Foto Memori
                <span id="photo-count-label" class="muted">0 / ${MAX_PHOTOS} foto &middot; JPG/PNG/WEBP</span>
              </label>
              <div id="photo-dropzone" class="photo-dropzone">
                <input id="inp-photo" type="file" accept="image/*" multiple hidden />
                <p><strong>Klik untuk pilih banyak foto</strong> atau seret beberapa gambar ke sini (maks. ${MAX_PHOTOS} foto)</p>
              </div>
              <div id="photo-preview-slot"></div>
            </div>

            <div class="form-group">
              <label class="form-label">
                Pesan Suara (Voice Note)
                <span class="muted">Opsional &middot; rekam langsung dari mikrofon</span>
              </label>
              <div class="voice-recorder-box">
                <button type="button" id="voice-rec-btn" class="rec-btn">🎙️ Rekam Suara</button>
                <span id="voice-status" class="voice-status-text">Belum ada rekaman suara</span>
                <button type="button" id="voice-clear-btn" class="btn btn-outline btn-sm" style="display:none;margin-left:auto;">Hapus</button>
                <audio id="voice-preview-audio" class="voice-preview-audio" controls style="display:none;"></audio>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">
                Momen / Suasana
                <span class="muted">Opsional</span>
              </label>
              <div class="occasion-chips" id="occasion-chips">
                <button type="button" class="occasion-chip" data-occ="Kangen">Kangen</button>
                <button type="button" class="occasion-chip" data-occ="Ulang Tahun">Ulang Tahun</button>
                <button type="button" class="occasion-chip" data-occ="Anniversary">Anniversary</button>
                <button type="button" class="occasion-chip" data-occ="Terima Kasih">Terima Kasih</button>
                <button type="button" class="occasion-chip" data-occ="Semangat">Semangat</button>
                <button type="button" class="occasion-chip" data-occ="Rahasia">Rahasia</button>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label" for="inp-unlock-at">
                Kunci Waktu / Hitung Mundur
                <span class="muted">Opsional &middot; surat baru terbuka di tanggal &amp; jam ini</span>
              </label>
              <input id="inp-unlock-at" class="form-input" type="datetime-local" />
            </div>

            <div class="form-group">
              <label class="form-label">
                Privasi Surat
                <span id="privacy-hint" class="muted">Tampil di beranda &amp; pencarian</span>
              </label>
              <div class="song-mode-tabs" id="privacy-tabs">
                <button type="button" class="song-mode-tab active" data-privacy="public">🌐 Publik</button>
                <button type="button" class="song-mode-tab" data-privacy="private">🔒 Privat (Hanya lewat Link)</button>
              </div>
              <div id="passcode-panel" style="display:none;margin-top:10px;">
                <input id="inp-passcode" class="form-input" type="text" maxlength="40" placeholder="Kode rahasia / PIN (opsional, contoh: 0212 atau nama panggilan)" autocomplete="off" />
                <div style="font-size:0.76rem;color:#71717a;margin-top:6px;">
                  Surat privat tidak akan muncul di Beranda atau Cari Surat. Jika diisi kode rahasia, penerima wajib memasukkannya sebelum surat terbuka.
                </div>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label" for="inp-sender">
                Dari (Pengirim)
                <span class="muted">Opsional &middot; kosongkan jika ingin anonim</span>
              </label>
              <input id="inp-sender" class="form-input" type="text" maxlength="40" placeholder="Anonim" />
            </div>

            <div class="form-group">
              <label class="form-label">Nuansa Kertas Surat</label>
              <div class="theme-swatches" id="theme-swatches">
                <button type="button" class="swatch active" data-theme="classic" title="Putih Klasik"></button>
                <button type="button" class="swatch" data-theme="cream" title="Kertas Krem"></button>
                <button type="button" class="swatch" data-theme="blush" title="Mawar Lembut"></button>
                <button type="button" class="swatch" data-theme="sky" title="Langit Pagi"></button>
                <button type="button" class="swatch" data-theme="sage" title="Daun Sage"></button>
              </div>
            </div>

            <button id="submit-btn" type="submit" class="btn btn-primary" style="width:100%;padding:14px;">
              Kirim Surat &amp; Lagu
            </button>
          </form>

          <aside class="preview-sticky">
            <div class="preview-label">Pratinjau Kartu MarieNote</div>
            <div id="live-preview" class="preview-card-wrap"></div>
          </aside>
        </div>
      </section>
    `;

    const inpRecipient = document.getElementById('inp-recipient');
    const inpMessage = document.getElementById('inp-message');
    const inpSender = document.getElementById('inp-sender');
    const inpUnlockAt = document.getElementById('inp-unlock-at');
    const charCount = document.getElementById('char-count');
    const inpSongSearch = document.getElementById('inp-song-search');
    const songResultsEl = document.getElementById('song-results');
    const selectedSongSlot = document.getElementById('selected-song-slot');
    const photoDropzone = document.getElementById('photo-dropzone');
    const inpPhoto = document.getElementById('inp-photo');
    const photoPreviewSlot = document.getElementById('photo-preview-slot');
    const photoCountLabel = document.getElementById('photo-count-label');
    const livePreview = document.getElementById('live-preview');

    function updatePreview() {
      const themeClass = state.theme !== 'classic' ? `theme-${state.theme}` : '';
      const previewUrls = state.photoItems.map((p) => p.previewUrl);
      const collageHtml = renderCardCollageHtml(previewUrls, state.recipient || 'Nama Penerima');

      const songTitlePreview =
        state.songMode === 'upload' && state.audioFile
          ? state.customSongTitle || state.audioFile.name.replace(/\.[^.]+$/, '')
          : state.song?.title || 'Belum memilih lagu';

      const songArtistPreview =
        state.songMode === 'upload' && state.audioFile
          ? state.customSongArtist || 'Audio Unggahan'
          : state.song?.artist || 'Cari lagu pengiring di sebelah kiri';

      const artHtml =
        state.songMode === 'search' && state.song?.artwork
          ? `<img class="card-art" src="${escapeHtml(state.song.artwork)}" alt="" />`
          : `<div class="card-art-fallback">♪</div>`;

      const isLong = state.message.length > 180 || state.message.includes('\n');

      livePreview.innerHTML = `
        <div class="letter-card ${themeClass}" style="animation:none;">
          ${collageHtml}
          <div class="card-body">
            <div class="card-meta-row">
              <span class="recipient-pill">Untuk ${escapeHtml(state.recipient || 'Nama Penerima')}</span>
              <span class="card-date">${state.occasion ? escapeHtml(state.occasion) : 'Hari ini'}</span>
            </div>
            <p class="card-excerpt">${escapeHtml(state.message || 'Tulis surat panjangmu di sini... Setiap paragraf dan foto memorimu akan tampil rapi sambil diiringi lagu pilihanmu.')}</p>
            ${isLong ? '<span class="read-more-hint">Baca surat lengkap &rarr;</span>' : ''}
          </div>
          <div class="card-music-strip">
            ${artHtml}
            <div class="card-song-text">
              <div class="card-song-title">${escapeHtml(songTitlePreview)}</div>
              <div class="card-song-artist">${escapeHtml(songArtistPreview)}</div>
            </div>
            <span class="card-play-badge">▶</span>
          </div>
        </div>
      `;
    }

    function renderPhotoThumbs() {
      photoCountLabel.textContent = `${state.photoItems.length} / ${MAX_PHOTOS} foto · JPG/PNG/WEBP`;
      if (!state.photoItems.length) {
        photoPreviewSlot.innerHTML = '';
        return;
      }
      photoPreviewSlot.innerHTML = `
        <div class="photo-preview-grid">
          ${state.photoItems
            .map(
              (item, idx) => `
              <div class="photo-thumb-item">
                <img src="${item.previewUrl}" alt="Foto ${idx + 1}" />
                <button type="button" class="photo-thumb-remove" data-idx="${idx}" aria-label="Hapus foto">&times;</button>
              </div>
            `
            )
            .join('')}
        </div>
      `;
      photoPreviewSlot.querySelectorAll('.photo-thumb-remove').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.photoItems.splice(Number(btn.dataset.idx), 1);
          renderPhotoThumbs();
          updatePreview();
        });
      });
    }

    function renderSelectedSong() {
      if (!state.song) {
        selectedSongSlot.innerHTML = '';
        return;
      }
      selectedSongSlot.innerHTML = `
        <div class="selected-song-chip">
          ${state.song.artwork ? `<img class="song-result-art" src="${escapeHtml(state.song.artwork)}" alt="" />` : '<div class="card-art-fallback">♪</div>'}
          <div class="song-result-info">
            <div class="song-result-title">${escapeHtml(state.song.title)}</div>
            <div class="song-result-artist">${escapeHtml(state.song.artist)}${state.song.duration ? ` · ${escapeHtml(state.song.duration)}` : ''}</div>
          </div>
          <button type="button" class="remove-btn" id="remove-song-btn" aria-label="Hapus lagu">&times;</button>
        </div>
      `;
      document.getElementById('remove-song-btn').addEventListener('click', () => {
        state.song = null;
        stopAudio();
        renderSelectedSong();
        updatePreview();
      });
    }

    inpRecipient.addEventListener('input', () => {
      state.recipient = inpRecipient.value;
      updatePreview();
    });

    inpMessage.addEventListener('input', () => {
      state.message = inpMessage.value;
      charCount.textContent = `${inpMessage.value.length} / ${MAX_MESSAGE_LEN}`;
      updatePreview();
    });

    inpSender.addEventListener('input', () => {
      state.sender = inpSender.value;
    });

    inpUnlockAt.addEventListener('change', () => {
      state.unlockAt = inpUnlockAt.value;
    });

    // Privacy toggle (Publik vs Privat + optional passcode)
    const privacyHint = document.getElementById('privacy-hint');
    const passcodePanel = document.getElementById('passcode-panel');
    const inpPasscode = document.getElementById('inp-passcode');

    document.querySelectorAll('#privacy-tabs .song-mode-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('#privacy-tabs .song-mode-tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        state.isPrivate = tab.dataset.privacy === 'private';
        passcodePanel.style.display = state.isPrivate ? 'block' : 'none';
        privacyHint.textContent = state.isPrivate
          ? 'Tersembunyi — hanya bisa dibuka lewat link'
          : 'Tampil di beranda & pencarian';
      });
    });

    inpPasscode.addEventListener('input', () => {
      state.passcode = inpPasscode.value;
    });

    // Occasion chips
    document.querySelectorAll('#occasion-chips .occasion-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const val = chip.dataset.occ;
        if (state.occasion === val) {
          state.occasion = '';
          chip.classList.remove('active');
        } else {
          document.querySelectorAll('#occasion-chips .occasion-chip').forEach((c) => c.classList.remove('active'));
          chip.classList.add('active');
          state.occasion = val;
        }
        updatePreview();
      });
    });

    // Voice Note Recorder (Browser MediaRecorder API — 100% free)
    const voiceRecBtn = document.getElementById('voice-rec-btn');
    const voiceStatus = document.getElementById('voice-status');
    const voiceClearBtn = document.getElementById('voice-clear-btn');
    const voicePreviewAudio = document.getElementById('voice-preview-audio');
    let mediaRecorder = null;
    let voiceChunks = [];
    let recTimer = null;
    let recSeconds = 0;

    voiceRecBtn.addEventListener('click', async () => {
      if (mediaRecorder && mediaRecorder.state === 'recording') {
        mediaRecorder.stop();
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showToast('Browser ini tidak mendukung perekaman mikrofon.');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        voiceChunks = [];
        recSeconds = 0;
        mediaRecorder = new MediaRecorder(stream);

        mediaRecorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) voiceChunks.push(ev.data);
        };

        mediaRecorder.onstop = () => {
          clearInterval(recTimer);
          stream.getTracks().forEach((t) => t.stop());
          voiceRecBtn.classList.remove('recording');
          voiceRecBtn.textContent = '🎙️ Rekam Ulang';

          const blob = new Blob(voiceChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
          state.voiceBlob = blob;
          if (state.voiceUrl) URL.revokeObjectURL(state.voiceUrl);
          state.voiceUrl = URL.createObjectURL(blob);

          voicePreviewAudio.src = state.voiceUrl;
          voicePreviewAudio.style.display = 'block';
          voiceClearBtn.style.display = 'inline-flex';
          voiceStatus.textContent = `Rekaman siap (${formatTime(recSeconds)})`;
        };

        mediaRecorder.start();
        voiceRecBtn.classList.add('recording');
        voiceRecBtn.textContent = '⏹ Stop Rekam';
        voiceStatus.textContent = 'Merekam... 0:00';
        recTimer = setInterval(() => {
          recSeconds += 1;
          voiceStatus.textContent = `Merekam... ${formatTime(recSeconds)}`;
        }, 1000);
      } catch {
        showToast('Izin mikrofon ditolak atau mikrofon tidak tersedia.');
      }
    });

    voiceClearBtn.addEventListener('click', () => {
      state.voiceBlob = null;
      if (state.voiceUrl) URL.revokeObjectURL(state.voiceUrl);
      state.voiceUrl = '';
      voicePreviewAudio.src = '';
      voicePreviewAudio.style.display = 'none';
      voiceClearBtn.style.display = 'none';
      voiceRecBtn.textContent = '🎙️ Rekam Suara';
      voiceStatus.textContent = 'Belum ada rekaman suara';
    });

    // Theme swatches
    document.querySelectorAll('#theme-swatches .swatch').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#theme-swatches .swatch').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.theme = btn.dataset.theme;
        updatePreview();
      });
    });

    // Automatically compress & resize memory photos on client so 6 photos stay well under Vercel's 4.5MB limit
    function compressImageFile(file, maxDim = 1200, quality = 0.78) {
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onerror = () => resolve({ file, previewUrl: '' });
        reader.onload = (ev) => {
          const img = new Image();
          img.onerror = () => resolve({ file, previewUrl: ev.target.result });
          img.onload = () => {
            let { width, height } = img;
            if (width > maxDim || height > maxDim) {
              const scale = Math.min(maxDim / width, maxDim / height);
              width = Math.round(width * scale);
              height = Math.round(height * scale);
            }
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, width, height);
            const previewUrl = canvas.toDataURL('image/jpeg', quality);
            canvas.toBlob(
              (blob) => {
                if (!blob) return resolve({ file, previewUrl });
                const compressed = new File(
                  [blob],
                  `${file.name.replace(/\.[^.]+$/, '') || 'memori'}.jpg`,
                  { type: 'image/jpeg' }
                );
                resolve({ file: compressed, previewUrl });
              },
              'image/jpeg',
              quality
            );
          };
          img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
      });
    }

    // Multi-photo upload handler
    async function handlePhotoFiles(fileList) {
      const files = Array.from(fileList || []);
      if (!files.length) return;

      const remaining = MAX_PHOTOS - state.photoItems.length;
      if (remaining <= 0) {
        showToast(`Maksimal ${MAX_PHOTOS} foto memori per surat.`);
        return;
      }

      const toAdd = files.slice(0, remaining);
      if (files.length > remaining) {
        showToast(`Hanya ${remaining} foto tambahan yang bisa dimasukkan (maks. ${MAX_PHOTOS}).`);
      }

      for (const file of toAdd) {
        if (!file.type.startsWith('image/')) {
          showToast('Lewati file non-gambar.');
          continue;
        }
        const compressedItem = await compressImageFile(file);
        state.photoItems.push(compressedItem);
        renderPhotoThumbs();
        updatePreview();
      }
      inpPhoto.value = '';
    }

    photoDropzone.addEventListener('click', () => inpPhoto.click());
    inpPhoto.addEventListener('change', () => handlePhotoFiles(inpPhoto.files));
    photoDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      photoDropzone.classList.add('dragover');
    });
    photoDropzone.addEventListener('dragleave', () => photoDropzone.classList.remove('dragover'));
    photoDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      photoDropzone.classList.remove('dragover');
      handlePhotoFiles(e.dataTransfer.files);
    });

    // Song mode tabs (Cari Lagu Penuh vs Upload Audio)
    const searchPanel = document.getElementById('song-mode-search-panel');
    const uploadPanel = document.getElementById('song-mode-upload-panel');
    const audioDropzone = document.getElementById('audio-dropzone');
    const audioDropzoneText = document.getElementById('audio-dropzone-text');
    const inpAudioFile = document.getElementById('inp-audio-file');
    const inpCustomTitle = document.getElementById('inp-custom-title');
    const inpCustomArtist = document.getElementById('inp-custom-artist');

    document.querySelectorAll('#song-mode-tabs .song-mode-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('#song-mode-tabs .song-mode-tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        state.songMode = tab.dataset.mode;
        searchPanel.style.display = state.songMode === 'search' ? 'block' : 'none';
        uploadPanel.style.display = state.songMode === 'upload' ? 'block' : 'none';
        updatePreview();
      });
    });

    audioDropzone.addEventListener('click', () => inpAudioFile.click());
    inpAudioFile.addEventListener('change', () => {
      const f = inpAudioFile.files[0];
      if (!f) return;
      if (!f.type.startsWith('audio/')) {
        showToast('Pilih file audio (MP3, M4A, WAV, OGG).');
        return;
      }
      if (f.size > 4 * 1024 * 1024) {
        showToast('Ukuran file audio maksimal 4MB agar lancar diunggah.');
        return;
      }
      state.audioFile = f;
      audioDropzoneText.innerHTML = `<strong>♪ ${escapeHtml(f.name)}</strong> (${(f.size / (1024 * 1024)).toFixed(1)} MB) &middot; klik untuk ganti`;
      updatePreview();
    });

    inpCustomTitle.addEventListener('input', () => {
      state.customSongTitle = inpCustomTitle.value;
      updatePreview();
    });
    inpCustomArtist.addEventListener('input', () => {
      state.customSongArtist = inpCustomArtist.value;
      updatePreview();
    });

    // Song search via full-length YouTube API
    let searchTimer = null;

    inpSongSearch.addEventListener('input', () => {
      const q = inpSongSearch.value.trim();
      clearTimeout(searchTimer);
      if (q.length < 2) {
        songResultsEl.style.display = 'none';
        return;
      }
      songResultsEl.style.display = 'block';
      songResultsEl.innerHTML = `<div style="padding:14px;font-size:0.84rem;color:#6e635b;">Mencari lagu penuh "${escapeHtml(q)}"...</div>`;

      searchTimer = setTimeout(async () => {
        try {
          const res = await fetch(`/api/songs?q=${encodeURIComponent(q)}`);
          const data = await res.json();
          const songs = data.songs || [];
          if (!songs.length) {
            songResultsEl.innerHTML = `<div style="padding:14px;font-size:0.84rem;color:#6e635b;">Lagu tidak ditemukan. Coba kata kunci lain.</div>`;
            return;
          }

          songResultsEl.innerHTML = songs
            .map(
              (s, idx) => `
              <div class="song-result-item" data-idx="${idx}">
                <img class="song-result-art" src="${escapeHtml(s.artwork)}" alt="" />
                <div class="song-result-info">
                  <div class="song-result-title">${escapeHtml(s.title)}</div>
                  <div class="song-result-artist">${escapeHtml(s.artist)}</div>
                </div>
                ${s.duration ? `<span class="song-duration-tag">${escapeHtml(s.duration)}</span>` : ''}
              </div>
            `
            )
            .join('');

          songResultsEl.querySelectorAll('.song-result-item').forEach((item) => {
            item.addEventListener('click', () => {
              const picked = songs[Number(item.dataset.idx)];
              state.song = picked;
              stopAudio();
              inpSongSearch.value = '';
              songResultsEl.style.display = 'none';
              renderSelectedSong();
              updatePreview();
            });
          });
        } catch {
          songResultsEl.innerHTML = `<div style="padding:14px;font-size:0.84rem;color:#dc2626;">Gagal mencari lagu. Periksa koneksi internet.</div>`;
        }
      }, 320);
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.song-search-container')) {
        songResultsEl.style.display = 'none';
      }
    });

    // Submit form -> immediately go to /s/:id
    document.getElementById('create-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.recipient.trim()) {
        showToast('Nama penerima wajib diisi.');
        inpRecipient.focus();
        return;
      }
      if (!state.message.trim()) {
        showToast('Isi surat wajib diisi.');
        inpMessage.focus();
        return;
      }
      if (state.songMode === 'search' && !state.song) {
        showToast('Pilih lagu pengiring terlebih dahulu.');
        inpSongSearch.focus();
        return;
      }
      if (state.songMode === 'upload' && !state.audioFile) {
        showToast('Unggah file lagu terlebih dahulu.');
        return;
      }

      const submitBtn = document.getElementById('submit-btn');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Mengirim surat...';

      // Start full-length YouTube song immediately inside the user click gesture!
      const isFutureLocked = state.unlockAt && new Date(state.unlockAt).getTime() > Date.now();
      const preStartedYt =
        !isFutureLocked && state.songMode === 'search' && Boolean(state.song?.youtubeId);
      if (preStartedYt) {
        startYouTubeNow(state.song.youtubeId);
      }

      try {
        const fd = new FormData();
        fd.append('recipient', state.recipient.trim());
        fd.append('message', state.message.trim());
        fd.append('sender', state.sender.trim());
        fd.append('occasion', state.occasion);
        fd.append('isPrivate', state.isPrivate ? 'true' : 'false');
        if (state.isPrivate && state.passcode.trim()) {
          fd.append('passcode', state.passcode.trim());
        }
        if (state.unlockAt) {
          fd.append('unlockAt', new Date(state.unlockAt).toISOString());
        }
        fd.append('theme', state.theme);

        if (state.songMode === 'upload' && state.audioFile) {
          fd.append('audio', state.audioFile);
          fd.append('songTitle', state.customSongTitle.trim());
          fd.append('songArtist', state.customSongArtist.trim());
        } else {
          fd.append('songTitle', state.song.title);
          fd.append('songArtist', state.song.artist);
          fd.append('songArtwork', state.song.artwork || '');
          fd.append('songYoutubeId', state.song.youtubeId || '');
          fd.append('songDurationSeconds', String(state.song.durationSeconds || 0));
          fd.append('songPreviewUrl', state.song.previewUrl || '');
          fd.append('songExternalUrl', state.song.externalUrl || '');
        }

        state.photoItems.forEach((item) => {
          fd.append('photos', item.file);
        });

        if (state.voiceBlob) {
          fd.append('voiceNote', state.voiceBlob, 'voice-note.webm');
        }

        const res = await fetch('/api/messages', { method: 'POST', body: fd });
        const rawText = await res.text();
        let data = {};
        try {
          data = JSON.parse(rawText);
        } catch {
          if (res.status === 413) {
            throw new Error('Total ukuran file terlalu besar (maks. 4MB di server). Coba kurangi ukuran audio atau foto.');
          }
          throw new Error('Server sedang sibuk. Silakan coba kirim lagi.');
        }
        if (!res.ok) throw new Error(data.error || 'Gagal menyimpan surat.');

        if (!preStartedYt) stopAudio();
        justCreatedMsg = data.message;
        showToast('Surat terkirim! Klik tombol bagikan untuk menyalin link.');
        navigate(data.sharePath, preStartedYt);
      } catch (err) {
        stopAudio();
        showToast(err.message || 'Terjadi kesalahan.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Kirim Surat & Lagu';
      }
    });

    updatePreview();
  }

  // --- VIEW 4: RECIPIENT DETAIL (/s/:id) ---
  async function renderDetail(id) {
    // If just created by sender, render immediately with zero extra fetch delay!
    if (justCreatedMsg && justCreatedMsg.id === id) {
      const msg = justCreatedMsg;
      justCreatedMsg = null;
      const unlockTime = msg.unlockAt ? new Date(msg.unlockAt).getTime() : 0;
      if (unlockTime > Date.now()) {
        renderLockedCountdown(msg, unlockTime, true);
      } else {
        showOpenedDetail(msg, true);
      }
      return;
    }

    appEl.innerHTML = `
      <section class="detail-page">
        <div style="text-align:center;padding:64px 0;color:#9a8f86;">Membuka surat...</div>
      </section>
    `;

    try {
      const res = await fetch(`/api/messages/${encodeURIComponent(id)}`);
      if (!res.ok) {
        appEl.innerHTML = `
          <section class="detail-page">
            <div class="empty-state">
              <h3>Surat tidak ditemukan</h3>
              <p style="margin-bottom:20px;">Link mungkin salah atau surat sudah tidak tersedia.</p>
              <a href="/" class="btn btn-primary" data-link>Kembali ke Beranda</a>
            </div>
          </section>
        `;
        return;
      }

      const data = await res.json();
      const msg = data.message;

      if (data.requiresPasscode) {
        renderPasscodeGate(msg);
        return;
      }

      const photos = getMessagePhotos(msg);
      const unlockTime = msg.unlockAt ? new Date(msg.unlockAt).getTime() : 0;
      const isLocked = unlockTime > Date.now();

      if (isLocked) {
        renderLockedCountdown(msg, unlockTime, false);
        return;
      }

      render3DEnvelopeGate(msg, photos);
    } catch {
      appEl.innerHTML = `<section class="detail-page"><div class="empty-state"><p>Gagal memuat surat.</p></div></section>`;
    }
  }

  function renderPasscodeGate(stub) {
    startFloatingNotes(2200);
    appEl.innerHTML = `
      <section class="detail-page">
        <div class="envelope-stage">
          <span class="occasion-tag">🔒 Surat Privat</span>
          <h1 class="greeting-title">Untuk <span>${escapeHtml(stub.recipient)}</span></h1>
          <p class="greeting-sub" style="margin-top:8px;">
            Surat ini dilindungi kode rahasia oleh pengirimnya. Masukkan kode rahasia untuk membuka amplop.
          </p>

          <form id="passcode-form" style="width:100%;max-width:360px;display:flex;flex-direction:column;gap:12px;margin-top:10px;">
            <input id="unlock-passcode-inp" class="form-input" type="password" placeholder="Masukkan kode rahasia..." autocomplete="off" required style="text-align:center;" />
            <button id="unlock-passcode-btn" type="submit" class="btn btn-primary" style="width:100%;padding:13px;">
              🔓 Buka Surat Privat
            </button>
          </form>
        </div>
      </section>
    `;

    const form = document.getElementById('passcode-form');
    const inp = document.getElementById('unlock-passcode-inp');
    const btn = document.getElementById('unlock-passcode-btn');

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = inp.value.trim();
      if (!code) return;
      btn.disabled = true;
      btn.textContent = 'Memeriksa kode...';

      try {
        const res = await fetch(`/api/messages/${encodeURIComponent(stub.id)}/unlock`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passcode: code }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Kode rahasia salah.');

        const msg = data.message;
        const unlockTime = msg.unlockAt ? new Date(msg.unlockAt).getTime() : 0;
        if (unlockTime > Date.now()) {
          renderLockedCountdown(msg, unlockTime, false);
        } else {
          render3DEnvelopeGate(msg, getMessagePhotos(msg));
        }
      } catch (err) {
        showToast(err.message || 'Kode rahasia salah.');
        btn.disabled = false;
        btn.textContent = '🔓 Buka Surat Privat';
        inp.focus();
      }
    });
  }

  function renderLockedCountdown(msg, unlockTime, isCreator) {
    startFloatingNotes(2000);
    appEl.innerHTML = `
      <section class="detail-page">
        <div class="envelope-stage">
          ${msg.occasion ? `<span class="occasion-tag">✦ ${escapeHtml(msg.occasion)}</span>` : ''}
          <h1 class="greeting-title">Surat Terkunci untuk <span>${escapeHtml(msg.recipient)}</span></h1>
          <p class="greeting-sub" style="margin-top:8px;">
            Surat ini dijadwalkan terbuka otomatis pada <strong>${formatDateTime(msg.unlockAt)}</strong>. Tunggu sebentar ya :)
          </p>

          <div class="envelope-3d-wrap" style="cursor:default;">
            <div class="envelope-3d">
              <div class="env-back"></div>
              <div class="env-letter-sheet">
                <span>Untuk ${escapeHtml(msg.recipient)}</span>
                <small>Tersegel hingga waktunya tiba</small>
              </div>
              <div class="env-front-pocket"></div>
              <div class="env-flap"></div>
              <div class="env-wax-seal">🔒</div>
            </div>
          </div>

          <div id="countdown-box" class="countdown-box"></div>

          <div style="display:flex;gap:12px;flex-wrap:wrap;justify-content:center;">
            <button id="copy-locked-link" class="btn btn-primary" type="button">Salin Link untuk Penerima</button>
            ${
              isCreator
                ? `<button id="preview-unlocked-btn" class="btn btn-outline" type="button">Intip Pratinjau Surat</button>`
                : ''
            }
          </div>
        </div>
      </section>
    `;

    document.getElementById('copy-locked-link').addEventListener('click', async () => {
      const url = `${window.location.origin}/s/${msg.id}`;
      try {
        await navigator.clipboard.writeText(url);
        showToast('Link surat terkunci berhasil disalin!');
      } catch {
        showToast(url);
      }
    });

    const previewBtn = document.getElementById('preview-unlocked-btn');
    if (previewBtn) {
      previewBtn.addEventListener('click', () => {
        if (countdownTimer) clearInterval(countdownTimer);
        showOpenedDetail(msg, true);
      });
    }

    const cdBox = document.getElementById('countdown-box');
    function tick() {
      const diff = unlockTime - Date.now();
      if (diff <= 0) {
        clearInterval(countdownTimer);
        countdownTimer = null;
        render3DEnvelopeGate(msg, getMessagePhotos(msg));
        return;
      }
      const d = Math.floor(diff / 86400000);
      const h = Math.floor((diff % 86400000) / 3600000);
      const m = Math.floor((diff % 3600000) / 60000);
      const s = Math.floor((diff % 60000) / 1000);
      cdBox.innerHTML = `
        <div class="cd-unit"><div class="cd-num">${d}</div><div class="cd-lbl">Hari</div></div>
        <div class="cd-unit"><div class="cd-num">${String(h).padStart(2, '0')}</div><div class="cd-lbl">Jam</div></div>
        <div class="cd-unit"><div class="cd-num">${String(m).padStart(2, '0')}</div><div class="cd-lbl">Menit</div></div>
        <div class="cd-unit"><div class="cd-num">${String(s).padStart(2, '0')}</div><div class="cd-lbl">Detik</div></div>
      `;
    }
    tick();
    countdownTimer = setInterval(tick, 1000);
  }

  function render3DEnvelopeGate(msg, photos) {
    startFloatingNotes(1800);
    appEl.innerHTML = `
      <section class="detail-page">
        <div id="env-stage" class="envelope-stage">
          <div class="env-stage-header">
            ${msg.occasion ? `<span class="occasion-tag">✦ ${escapeHtml(msg.occasion)}</span>` : ''}
            <h1 class="greeting-title">Untuk <span>${escapeHtml(msg.recipient)}</span></h1>
            <p class="greeting-sub" style="margin-top:8px;margin-bottom:0;">
              Seseorang menitipkan sebuah surat${photos.length ? `, ${photos.length} foto memori,` : ''}${msg.voiceNoteUrl ? ' pesan suara,' : ''} dan lagu khusus untukmu. Klik segel <strong>M</strong> untuk membuka amplop.
            </p>
          </div>

          <div id="env-3d-trigger" class="envelope-3d-wrap" role="button" tabindex="0" aria-label="Buka amplop surat">
            <div class="envelope-3d">
              <div class="env-back"></div>
              <div class="env-letter-sheet">
                <span>Untuk ${escapeHtml(msg.recipient)}</span>
                <small>♪ ${escapeHtml(msg.song?.title || 'Lagu khusus')}</small>
              </div>
              <div class="env-front-pocket"></div>
              <div class="env-flap"></div>
              <div class="env-wax-seal">M</div>
            </div>
          </div>

          <div class="env-stage-cta">
            <button id="open-envelope-btn" class="btn btn-primary" style="padding:13px 28px;font-size:0.96rem;">
              ♪ Buka Amplop &amp; Putar Lagu
            </button>
          </div>
        </div>
      </section>
    `;

    let opened = false;
    function triggerOpen() {
      if (opened) return;
      opened = true;
      // Start full-length YouTube song immediately on envelope click gesture!
      if (!msg.song?.audioUrl && msg.song?.youtubeId) {
        startYouTubeNow(msg.song.youtubeId);
      }
      const stage = document.getElementById('env-stage');
      const wrap = document.getElementById('env-3d-trigger');
      if (stage) stage.classList.add('is-opening');
      if (wrap) {
        wrap.classList.add('opened');
        const r = wrap.getBoundingClientRect();
        spawnCuteClickBurst(r.left + r.width / 2, r.top + r.height / 2, 12);
      }
      setTimeout(() => {
        if (stage) stage.classList.add('is-fading-out');
      }, 780);
      setTimeout(() => showOpenedDetail(msg, true), 1150);
    }

    document.getElementById('env-3d-trigger').addEventListener('click', triggerOpen);
    document.getElementById('env-3d-trigger').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        triggerOpen();
      }
    });
    document.getElementById('open-envelope-btn').addEventListener('click', triggerOpen);
  }

  function showOpenedDetail(msg, autoplay) {
    const themeClass = msg.theme && msg.theme !== 'classic' ? `theme-${escapeHtml(msg.theme)}` : '';
    const isShort = (msg.message || '').length < 140 && !(msg.message || '').includes('\n');
    const photos = getMessagePhotos(msg);

    const tilts = [-2.4, 2.1, -1.6, 2.5, -2.0, 1.7, -1.4, 2.2];
    const galleryHtml = photos.length
      ? `
        <div class="memory-gallery-section cascade-3">
          <div class="memory-gallery-label">
            ✦ ${photos.length > 1 ? `${photos.length} Foto Memori` : 'Foto Memori'} &middot; klik untuk perbesar
          </div>
          <div class="polaroid-gallery ${photos.length === 1 ? 'single-photo' : ''}">
            ${photos
              .map(
                (src, idx) => `
                <figure
                  class="polaroid-item"
                  data-photo-idx="${idx}"
                  style="--tilt:${tilts[idx % tilts.length]}deg; --tape-rot:${idx % 2 === 0 ? '-3deg' : '3deg'}; --delay:${180 + idx * 110}ms;"
                >
                  <img src="${escapeHtml(src)}" alt="Foto memori ${idx + 1} untuk ${escapeHtml(msg.recipient)}" />
                  <figcaption class="polaroid-caption">memori #${idx + 1}</figcaption>
                </figure>
              `
              )
              .join('')}
          </div>
        </div>
      `
      : '';

    const voiceHtml = msg.voiceNoteUrl
      ? `
        <div class="voice-note-card cascade-3">
          <div class="voice-note-head">
            <span class="voice-note-icon">🎙️</span>
            <div>
              <div class="voice-note-title">Pesan Suara untukmu</div>
              <div class="voice-note-sub">Lagu latar otomatis dijeda saat kamu memutar pesan suara ini</div>
            </div>
          </div>
          <audio id="detail-voice-audio" controls src="${escapeHtml(msg.voiceNoteUrl)}"></audio>
        </div>
      `
      : '';

    const artHtml = msg.song?.artwork
      ? `<img id="player-art" class="player-art" src="${escapeHtml(msg.song.artwork)}" alt="${escapeHtml(msg.song.title)}" />`
      : `<div id="player-art" class="player-art" style="background:rgba(255,255,255,0.12);display:flex;align-items:center;justify-content:center;font-size:1.5rem;">♪</div>`;

    const hasPlayableAudio = Boolean(msg.song?.audioUrl || msg.song?.youtubeId || msg.song?.previewUrl);
    const initialTotalLabel = msg.song?.durationSeconds ? formatTime(msg.song.durationSeconds) : '--:--';

    appEl.innerHTML = `
      <section class="detail-page">
        <div class="recipient-view">
          ${msg.occasion ? `<span class="occasion-tag cascade-1">✦ ${escapeHtml(msg.occasion)}</span>` : ''}

          <div class="greeting-row cascade-1">
            <h1 class="greeting-title">Halo, <span>${escapeHtml(msg.recipient)}</span></h1>
            <button id="share-circle-btn" class="share-circle-btn" type="button" title="Bagikan / Salin link surat" aria-label="Bagikan link surat">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>
            </button>
          </div>

          <p class="greeting-sub cascade-1">
            Seseorang menitipkan sebuah lagu${photos.length ? ', foto-foto kenangan,' : ''} dan pesan khusus untukmu. Semoga kamu menyukainya :)
          </p>

          <div class="sticky-player-wrap cascade-2">
            <div id="music-player-card" class="music-player">
              <div class="player-main">
                <div class="player-art-wrap">${artHtml}</div>
                <div class="player-meta">
                  <div class="player-title">${escapeHtml(msg.song?.title || 'Untitled Song')}</div>
                  <div class="player-artist">${escapeHtml(msg.song?.artist || '')}</div>
                  <div class="player-controls-row">
                    ${
                      hasPlayableAudio
                        ? `
                          <button id="play-toggle-btn" class="player-play-btn" type="button" aria-label="Putar atau jeda lagu">
                            <span id="play-icon-circle" class="play-icon-circle">▶</span>
                            <span id="play-label">Putar Lagu</span>
                          </button>
                          <span id="eq-bars" class="eq-bars"><span></span><span></span><span></span></span>
                        `
                        : `<span style="font-size:0.78rem;color:rgba(255,255,255,0.65);">Audio tidak tersedia</span>`
                    }
                  </div>
                </div>
              </div>

              ${
                hasPlayableAudio
                  ? `
                    <div class="player-progress-row">
                      <span id="time-current">0:00</span>
                      <div id="progress-bar" class="player-progress">
                        <div id="progress-fill" class="player-progress-fill"></div>
                      </div>
                      <span id="time-total">${initialTotalLabel}</span>
                    </div>
                  `
                  : ''
              }
            </div>
          </div>

          ${voiceHtml}

          ${galleryHtml}

          <p class="message-intro-label cascade-4">Juga, ini pesan dari pengirimnya:</p>

          <article class="detail-card ${themeClass} cascade-4">
            <div class="detail-message ${isShort ? 'short-msg' : ''}">${escapeHtml(msg.message)}</div>
            ${msg.sender ? `<p class="detail-sender">— ${escapeHtml(msg.sender)}</p>` : ''}
          </article>

          <p class="sent-date-line">Dikirim pada ${formatDate(msg.createdAt)}</p>

          <div class="detail-reaction-row">
            <button id="like-btn" class="like-btn" type="button">
              <span>♥</span> <span id="like-count">${msg.likes || 0}</span>
            </button>
            <button id="save-gallery-btn" class="btn btn-primary btn-sm" type="button">⬇ Simpan ke Galeri</button>
            <button id="copy-link-btn" class="btn btn-outline btn-sm" type="button">Salin Link</button>
          </div>

          <div class="recipient-cta-box">
            <p>Ingin mengirim lagu &amp; surat untuk seseorang juga?</p>
            <a href="/submit" class="btn btn-dark" data-link>Kirim Surat &amp; Lagu</a>
          </div>
        </div>
      </section>
    `;

    document.querySelectorAll('.polaroid-item[data-photo-idx]').forEach((item) => {
      item.addEventListener('click', () => {
        openLightboxGallery(photos, Number(item.dataset.photoIdx));
      });
    });

    document.getElementById('share-circle-btn').addEventListener('click', () => openShareModal(msg));
    document.getElementById('save-gallery-btn').addEventListener('click', () => openShareModal(msg));
    document.getElementById('copy-link-btn').addEventListener('click', async () => {
      const shareUrl = `${window.location.origin}/s/${msg.id}`;
      try {
        await navigator.clipboard.writeText(shareUrl);
        showToast('Link surat berhasil disalin!');
      } catch {
        showToast(shareUrl);
      }
    });

    const likeBtn = document.getElementById('like-btn');
    const likeCount = document.getElementById('like-count');
    let liked = false;
    let currentLikes = Number(msg.likes || 0);
    likeBtn.addEventListener('click', async () => {
      spawnHeartBurst(likeBtn);
      if (liked) return;
      liked = true;
      currentLikes += 1;
      likeCount.textContent = currentLikes;
      likeBtn.classList.add('liked');
      try {
        const r = await fetch(`/api/messages/${encodeURIComponent(msg.id)}/like`, { method: 'POST' });
        if (r.ok) {
          const d = await r.json();
          if (typeof d.likes === 'number') {
            currentLikes = d.likes;
            likeCount.textContent = d.likes;
          }
        }
      } catch {
        // Keep optimistic UI state
      }
    });

    // Pause background music automatically when playing voice note
    const voiceAudioEl = document.getElementById('detail-voice-audio');
    if (voiceAudioEl) {
      voiceAudioEl.addEventListener('play', () => {
        if (activeAudio && !activeAudio.paused) activeAudio.pause();
        if (activeYtPlayer && typeof activeYtPlayer.pauseVideo === 'function') {
          activeYtPlayer.pauseVideo();
        }
      });
    }

    if (hasPlayableAudio) {
      const keepExistingYt =
        !msg.song.audioUrl &&
        msg.song.youtubeId &&
        activeYtVideoId === msg.song.youtubeId;
      if (!keepExistingYt) {
        stopAudio();
      }

      const playerCard = document.getElementById('music-player-card');
      const playBtn = document.getElementById('play-toggle-btn');
      const playIconCircle = document.getElementById('play-icon-circle');
      const playLabel = document.getElementById('play-label');
      const artEl = document.getElementById('player-art');
      const eqBars = document.getElementById('eq-bars');
      const timeCur = document.getElementById('time-current');
      const timeTot = document.getElementById('time-total');
      const progressBar = document.getElementById('progress-bar');
      const progressFill = document.getElementById('progress-fill');

      function setPlayingUI(isPlaying) {
        if (!playIconCircle || !playLabel) return;
        playIconCircle.textContent = isPlaying ? '❚❚' : '▶';
        playLabel.textContent = isPlaying ? 'Jeda Lagu' : 'Putar Lagu';
        artEl.classList.toggle('spinning', isPlaying);
        eqBars.classList.toggle('playing', isPlaying);
        playerCard.classList.toggle('is-playing', isPlaying);
        if (isPlaying) {
          startFloatingNotes(850);
        } else {
          stopFloatingNotes();
        }
      }

      function initHtml5Audio(srcUrl) {
        activeAudio = new Audio(srcUrl);
        activeAudio.loop = true;

        activeAudio.addEventListener('loadedmetadata', () => {
          timeTot.textContent = formatTime(activeAudio.duration);
        });

        activeAudio.addEventListener('timeupdate', () => {
          timeCur.textContent = formatTime(activeAudio.currentTime);
          if (activeAudio.duration) {
            progressFill.style.width = `${(activeAudio.currentTime / activeAudio.duration) * 100}%`;
          }
        });

        activeAudio.addEventListener('play', () => setPlayingUI(true));
        activeAudio.addEventListener('pause', () => setPlayingUI(false));

        playBtn.onclick = () => {
          if (activeAudio.paused) {
            activeAudio.play().catch(() => showToast('Klik tombol Putar Lagu untuk memutar musik.'));
          } else {
            activeAudio.pause();
          }
        };

        progressBar.onclick = (e) => {
          if (!activeAudio.duration) return;
          const rect = progressBar.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          activeAudio.currentTime = ratio * activeAudio.duration;
        };

        if (autoplay) {
          activeAudio.play().catch(() => setPlayingUI(false));
        }
      }

      if (msg.song.audioUrl) {
        initHtml5Audio(msg.song.audioUrl);
      } else if (msg.song.youtubeId) {
        function startProgressSync() {
          if (ytProgressTimer) clearInterval(ytProgressTimer);
          ytProgressTimer = setInterval(() => {
            if (!activeYtPlayer || typeof activeYtPlayer.getCurrentTime !== 'function') return;
            const cur = activeYtPlayer.getCurrentTime() || 0;
            const total = activeYtPlayer.getDuration() || msg.song.durationSeconds || 0;
            timeCur.textContent = formatTime(cur);
            if (total > 0) {
              timeTot.textContent = formatTime(total);
              progressFill.style.width = `${Math.min(100, (cur / total) * 100)}%`;
            }
          }, 250);
        }

        let fallbackQueue = null;
        let fallbackPreviewUrl = msg.song.previewUrl || '';
        let fallbackRunning = false;

        async function handleYouTubeError() {
          if (fallbackRunning) return;
          fallbackRunning = true;

          // Fetch alternative embeddable full-length lyric/audio tracks once
          if (fallbackQueue === null) {
            fallbackQueue = [];
            try {
              const q = `${msg.song.title || ''} ${msg.song.artist || ''}`.trim();
              const r = await fetch(
                `/api/song-fallback?q=${encodeURIComponent(q)}&exclude=${encodeURIComponent(msg.song.youtubeId)}`
              );
              const d = await r.json();
              if (Array.isArray(d.youtubeIds)) fallbackQueue = d.youtubeIds.slice(0, 4);
              if (!fallbackPreviewUrl && d.previewUrl) fallbackPreviewUrl = d.previewUrl;
            } catch {
              fallbackQueue = [];
            }
          }

          if (fallbackQueue.length > 0) {
            const nextId = fallbackQueue.shift();
            fallbackRunning = false;
            startYouTubeNow(nextId);
            return;
          }

          destroyYtPlayer();
          fallbackRunning = false;
          if (fallbackPreviewUrl) {
            initHtml5Audio(fallbackPreviewUrl);
          } else {
            setPlayingUI(false);
            showToast('Lagu ini dibatasi oleh YouTube. Coba pilih versi lirik/audio lain.');
          }
        }

        ytUiListeners = {
          onReady: (player) => {
            const dur = player.getDuration();
            if (dur > 0) timeTot.textContent = formatTime(dur);
            startProgressSync();
          },
          onState: (isPlaying, player) => {
            setPlayingUI(isPlaying);
            const dur = player.getDuration();
            if (dur > 0) timeTot.textContent = formatTime(dur);
          },
          onError: () => {
            handleYouTubeError();
          },
        };

        if (!keepExistingYt) {
          startYouTubeNow(msg.song.youtubeId);
        } else if (activeYtError) {
          handleYouTubeError();
        } else {
          if (activeYtPlaying) setPlayingUI(true);
          if (activeYtReady) startProgressSync();
        }

        playBtn.onclick = () => {
          if (!activeYtReady || !activeYtPlayer) {
            startYouTubeNow(msg.song.youtubeId);
            return;
          }
          if (activeYtPlaying) {
            activeYtPlayer.pauseVideo();
          } else {
            activeYtPlayer.unMute();
            activeYtPlayer.playVideo();
          }
        };

        progressBar.onclick = (e) => {
          if (!activeYtReady || !activeYtPlayer) return;
          const total = activeYtPlayer.getDuration() || msg.song.durationSeconds || 0;
          if (!total) return;
          const rect = progressBar.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          activeYtPlayer.seekTo(ratio * total, true);
          timeCur.textContent = formatTime(ratio * total);
          progressFill.style.width = `${ratio * 100}%`;
        };
      } else if (msg.song.previewUrl) {
        initHtml5Audio(msg.song.previewUrl);
      }
    }
  }

  // --- Router ---
  function renderRoute(keepAudio = false) {
    if (!keepAudio) stopAudio();
    const path = window.location.pathname;
    document.querySelectorAll('.nav-link').forEach((a) => {
      a.classList.toggle('active', a.getAttribute('href') === path);
    });

    if (path === '/' || path === '') {
      renderHome();
    } else if (path === '/browse') {
      renderBrowse();
    } else if (path === '/submit') {
      renderSubmit();
    } else if (path.startsWith('/s/')) {
      const id = decodeURIComponent(path.slice(3).replace(/\/$/, ''));
      renderDetail(id);
    } else {
      renderHome();
    }
  }

  renderRoute();
})();
