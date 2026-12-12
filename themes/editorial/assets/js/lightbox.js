/**
 * Obscura lightbox — PhotoSwipe integration
 *
 * Expects gallery items with this markup:
 *
 *   <a class="gallery-item" href="/photography/gallery/photo/"
 *      data-pswp-src="/assets/images/gallery/photo-2400w.webp"
 *      data-pswp-desktop-src="/assets/lightbox/gallery/photo-lossless.webp"
 *      data-pswp-width="2400"
 *      data-pswp-height="1600"
 *      data-pswp-title="Photo Title"
 *      data-pswp-location="Berlin, Germany"
 *      data-pswp-camera="Leica M10"
 *      data-pswp-date="2024-11-15"
 *      data-pswp-permalink="/photography/gallery/photo/">
 *     <img src="..." alt="..." />
 *   </a>
 */

(function () {
  'use strict';

  function initLightbox() {
    var grids = document.querySelectorAll('.gallery-grid');
    if (!grids.length) return;

    // PhotoSwipe must be loaded globally (via script tag or import)
    if (typeof PhotoSwipe === 'undefined') {
      console.warn('PhotoSwipe not loaded — lightbox disabled');
      return;
    }

    grids.forEach(function (grid) {
      // Read display-field config from data attribute (default: date + location)
      var fieldsAttr = grid.getAttribute('data-lightbox-fields') || '';
      var displayFields = fieldsAttr ? fieldsAttr.split(',') : ['date', 'location'];

      grid.addEventListener('click', function (e) {
        var item = e.target.closest('.gallery-item');
        if (!item) return;
        e.preventDefault();

        var items = Array.from(grid.querySelectorAll('.gallery-item'));
        var index = items.indexOf(item);
        var useMobileVariant = window.matchMedia(
          '(max-width: 48em), (hover: none) and (pointer: coarse)',
        ).matches;

        var slides = items.map(function (el) {
          var thumbnail = el.querySelector('img');
          var desktopSrc = el.getAttribute('data-pswp-desktop-src');
          return {
            src: (!useMobileVariant && desktopSrc) || el.getAttribute('data-pswp-src') || '',
            loadOnDemand: Boolean(desktopSrc),
            msrc: desktopSrc && thumbnail && thumbnail.complete && thumbnail.naturalWidth
              ? thumbnail.currentSrc
              : '',
            width: parseInt(el.getAttribute('data-pswp-width') || '0', 10),
            height: parseInt(el.getAttribute('data-pswp-height') || '0', 10),
            alt: thumbnail ? thumbnail.alt : '',
            location: el.getAttribute('data-pswp-location') || '',
            date: el.getAttribute('data-pswp-date') || '',
            permalink: el.getAttribute('data-pswp-permalink') || '',
            originalUrl: el.getAttribute('data-pswp-original-url') || '',
            originalName: el.getAttribute('data-pswp-original-name') || '',
          };
        });

        openLightbox(slides, index, displayFields);
      });
    });
  }

  var EDGE_ZONE = 0.1; // 10% ширины вьюпорта с каждой стороны
  var WHEEL_LINE_PX = 18;
  var WHEEL_GESTURE_THRESHOLD = 50;
  var WHEEL_AXIS_RATIO = 1.5;
  var WHEEL_AXIS_NOISE_PX = 8;
  var WHEEL_GESTURE_PAUSE_MS = 180;
  var WHEEL_GESTURE_MIN_DELTA = 12;
  var WHEEL_GESTURE_REACCELERATION_RATIO = 1.5;
  var WHEEL_GESTURE_DECELERATION_RATIO = 0.95;

  function isZoomed(pswp) {
    var slide = pswp.currSlide;
    return Boolean(slide && slide.zoomLevels && slide.currZoomLevel > slide.zoomLevels.fit + 0.01);
  }

  function handleZoneAction(pswp, originalEvent) {
    var width = pswp.element.clientWidth || window.innerWidth;
    var x = originalEvent.clientX;
    var inEdge = x <= width * EDGE_ZONE || x >= width * (1 - EDGE_ZONE);

    if (inEdge) {
      // в зуме края инертны — ничего не делаем
      if (isZoomed(pswp) || pswp.getNumItems() < 2) return;
      if (x <= width * EDGE_ZONE) pswp.prev(); else pswp.next();
      return;
    }

    // центр: скрыть/показать все слои (встроенный toggle-controls)
    pswp.element.classList.toggle('pswp--ui-visible');
  }

  function openLightbox(slides, index, displayFields) {
    var loadOnDemand = slides.some(function (slide) { return slide.loadOnDemand; });
    var pswpOptions = {
      dataSource: slides,
      index: index,
      bgOpacity: 1,
      showHideAnimationType: 'fade',
      padding: { top: 0, bottom: 0, left: 0, right: 0 },
      arrowPrev: false,
      arrowNext: false,
      wheelToZoom: true,
      closeOnVerticalDrag: true,

      zoomSVG:
        '<svg aria-hidden="true" class="pswp__icn" viewBox="0 0 32 32" width="32" height="32">' +
        '<use class="pswp__icn-shadow" xlink:href="#pswp__icn-zoom"/>' +
        '<path id="pswp__icn-zoom" d="M14 8a6 6 0 0 1 6 6 6 6 0 0 1-6 6 6 6 0 0 1-6-6 6 6 0 0 1 6-6zm0 2a4 4 0 0 0-4 4 4 4 0 0 0 4 4 4 4 0 0 0 4-4 4 4 0 0 0-4-4z"/>' +
        '<path d="M16.09 17.5L22.59 24 24 22.59 17.5 16.09z"/>' +
        '<path fill="currentColor" class="pswp__zoom-icn-bar-h" d="M11 13h6v2h-6z"/>' +
        '<path fill="currentColor" class="pswp__zoom-icn-bar-v" d="M13 11h2v6h-2z"/>' +
        '</svg>',

      // Custom caption
      captionEl: true,

      imageClickAction: function (point, e) { handleZoneAction(lightbox, e); },
      bgClickAction: function (point, e) { handleZoneAction(lightbox, e); },
      tapAction: function (point, e) { handleZoneAction(lightbox, e); },
    };
    if (loadOnDemand) pswpOptions.preload = [0, 0];

    var lightbox = new PhotoSwipe(pswpOptions);

    var wheelAxis = null;
    var wheelDistance = 0;
    var wheelTransitioned = false;
    var wheelResetTimer = null;
    var wheelLastDeltaX = 0;
    var wheelDecelerationSamples = 0;

    function resetWheelGesture() {
      wheelAxis = null;
      wheelDistance = 0;
      wheelTransitioned = false;
      wheelResetTimer = null;
      wheelLastDeltaX = 0;
      wheelDecelerationSamples = 0;
    }

    function onWheel(event) {
      var originalEvent = event.originalEvent;
      if (!originalEvent || originalEvent.ctrlKey) return;

      var deltaX = originalEvent.deltaX * (originalEvent.deltaMode === 1
        ? WHEEL_LINE_PX
        : originalEvent.deltaMode === 2
          ? (lightbox.element.clientWidth || window.innerWidth)
          : 1);
      var deltaY = originalEvent.deltaY * (originalEvent.deltaMode === 1
        ? WHEEL_LINE_PX
        : originalEvent.deltaMode === 2
          ? (lightbox.element.clientHeight || window.innerHeight)
          : 1);
      if (deltaX === 0 && deltaY === 0) return;
      if (wheelAxis === null) {
        if (Math.abs(deltaX) > Math.abs(deltaY) * WHEEL_AXIS_RATIO) wheelAxis = 'x';
        else if (Math.abs(deltaY) > WHEEL_AXIS_NOISE_PX) wheelAxis = 'y';
        else return;
      }

      if (wheelResetTimer !== null) window.clearTimeout(wheelResetTimer);
      wheelResetTimer = window.setTimeout(resetWheelGesture, WHEEL_GESTURE_PAUSE_MS);
      if (wheelAxis === 'y') return;

      event.preventDefault();

      if (isZoomed(lightbox)) {
        var slide = lightbox.currSlide;
        if (slide && slide.pan && typeof slide.panTo === 'function') {
          slide.panTo(slide.pan.x - deltaX, slide.pan.y);
        }
        return;
      }

      if (lightbox.getNumItems() < 2) return;
      var deltaMagnitude = Math.abs(deltaX);
      var previousMagnitude = Math.abs(wheelLastDeltaX);
      var directionChanged = wheelLastDeltaX !== 0 && deltaX * wheelLastDeltaX < 0;
      var resumedAfterDeceleration = wheelDecelerationSamples >= 2
        && deltaMagnitude >= WHEEL_GESTURE_MIN_DELTA
        && deltaMagnitude >= previousMagnitude * WHEEL_GESTURE_REACCELERATION_RATIO;

      if (wheelTransitioned && deltaMagnitude >= WHEEL_GESTURE_MIN_DELTA
        && (directionChanged || resumedAfterDeceleration)) {
        wheelTransitioned = false;
        wheelDistance = 0;
        wheelDecelerationSamples = 0;
      } else if (wheelTransitioned) {
        if (deltaMagnitude < previousMagnitude * WHEEL_GESTURE_DECELERATION_RATIO) {
          wheelDecelerationSamples += 1;
        }
        wheelLastDeltaX = deltaX;
        return;
      }

      wheelLastDeltaX = deltaX;
      wheelDistance += deltaX;
      if (Math.abs(wheelDistance) < WHEEL_GESTURE_THRESHOLD) return;

      wheelTransitioned = true;
      if (wheelDistance > 0) lightbox.next();
      else lightbox.prev();
    }

    lightbox.on('wheel', onWheel);
    lightbox.on('close', function () {
      if (wheelResetTimer !== null) window.clearTimeout(wheelResetTimer);
      resetWheelGesture();
    });

    if (loadOnDemand) {
      // PhotoSwipe creates adjacent slides even with preloading disabled.
      // Show their cached thumbnails and load the large file on activation.
      lightbox.addFilter('placeholderSrc', function (src, content) {
        return content.data.loadOnDemand ? content.data.msrc || src : src;
      });
      lightbox.on('contentLoadImage', function (event) {
        if (event.content.data.loadOnDemand && event.content.index !== lightbox.currIndex) {
          event.preventDefault();
        }
      });
      lightbox.on('contentActivate', function (event) {
        var content = event.content;
        if (content.data.loadOnDemand && content.element && !content.isError() && !content.element.hasAttribute('src')) {
          content.loadImage(false);
        }
      });
    }

    // Add custom caption UI
    lightbox.on('uiRegister', function () {
      lightbox.ui.registerElement({
        name: 'download-original',
        order: 15,
        isButton: true,
        tagName: 'a',
        appendTo: 'bar',
        title: 'Скачать оригинал',
        ariaLabel: 'Скачать оригинал',
        html: {
          isCustomSVG: true,
          inner:
            '<path id="pswp__icn-download" d="M15 8h2v8.5l3.75-3.75 1.4 1.4L16 20.4l-6.15-6.15 1.4-1.4L15 16.5V8zM8 18.5v5.5h16v-5.5h-2v3.5H10v-3.5z"/>',
          outlineID: 'pswp__icn-download',
        },
        onInit: function (el) {
          function updateDownload() {
            var slide = lightbox.currSlide;
            var data = slide && slide.data;
            if (!data || !data.originalUrl) {
              el.style.display = 'none';
              el.removeAttribute('href');
              el.removeAttribute('download');
              return;
            }
            el.href = data.originalUrl;
            el.setAttribute('download', data.originalName || '');
            el.style.display = '';
          }

          updateDownload();
          lightbox.on('change', updateDownload);
        },
      });

      lightbox.ui.registerElement({
        name: 'info',
        order: 17,
        isButton: true,
        tagName: 'a',
        appendTo: 'bar',
        title: 'Открыть страницу фото',
        ariaLabel: 'Открыть страницу фото',
        html: {
          isCustomSVG: true,
          inner:
            '<path id="pswp__icn-info" d="M16 8a8 8 0 0 1 8 8 8 8 0 0 1-8 8 8 8 0 0 1-8-8 8 8 0 0 1 8-8zm0 2a6 6 0 0 0-6 6 6 6 0 0 0 6 6 6 6 0 0 0 6-6 6 6 0 0 0-6-6z"/>' +
            '<path d="M16 11.5a1 1 0 0 1 1 1 1 1 0 0 1-1 1 1 1 0 0 1-1-1 1 1 0 0 1 1-1z"/>' +
            '<path d="M15 16h2v4.5h-2z"/>',
          outlineID: 'pswp__icn-info',
        },
        onInit: function (el) {
          function updateInfo() {
            var slide = lightbox.currSlide;
            var data = slide && slide.data;
            if (!data || !data.permalink) {
              el.style.display = 'none';
              el.removeAttribute('href');
              return;
            }
            el.href = data.permalink;
            el.style.display = '';
          }

          updateInfo();
          lightbox.on('change', updateInfo);
        },
      });

      lightbox.ui.registerElement({
        name: 'custom-caption-bar',
        order: 9,
        isButton: false,
        appendTo: 'root',
        onInit: function (el) {
          el.classList.add('pswp-caption-bar');

          var meta = document.createElement('div');
          meta.className = 'pswp-meta';

          el.appendChild(meta);

          function updateCaptionBar() {
            var slide = lightbox.currSlide;
            var data = slide && slide.data;
            if (!data) {
              meta.innerHTML = '';
              meta.style.display = 'none';
              return;
            }

            var showDate = displayFields.indexOf('date') !== -1;
            var showLocation = displayFields.indexOf('location') !== -1;

            var metaParts = [];
            if (showLocation && data.location) {
              metaParts.push(
                '<span class="pswp-meta__location">' +
                  escapeHtml(data.location) +
                  '</span>',
              );
            }
            if (showDate && data.date) {
              metaParts.push(
                '<span class="pswp-meta__date">' +
                  escapeHtml(data.date) +
                  '</span>',
              );
            }

            meta.innerHTML = metaParts.join('');
            meta.style.display = metaParts.length ? '' : 'none';
          }

          updateCaptionBar();
          lightbox.on('change', updateCaptionBar);
        },
      });
    });

    lightbox.init();
  }

  function escapeHtml(str) {
    var div = document.createElement('div');
    div.appendChild(document.createTextNode(str));
    return div.innerHTML;
  }

  // Init on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLightbox);
  } else {
    initLightbox();
  }
})();
