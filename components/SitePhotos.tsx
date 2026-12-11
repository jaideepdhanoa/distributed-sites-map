"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { LISTING_THUMB_CAP, esriCredit, galleryModel, imageCandidates, isPhotoDeferred, photoSetSummary, roleLabel, streetViewEmbedSrc, type PhotoCard } from "@/lib/photos";
import type { SitePhoto } from "@/lib/types";

function altFor(photo: SitePhoto) {
  return photo.caption || roleLabel(photo.role);
}

function Frame({ photo, size, onMissing, hold = false }: { photo: SitePhoto; size: "thumb" | "full"; onMissing: () => void; hold?: boolean }) {
  const sources = imageCandidates(photo, size);
  const [index, setIndex] = useState(0);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const missing = useRef(onMissing);
  missing.current = onMissing;
  const imgRef = useRef<HTMLImageElement>(null);
  const src = sources[index] || "";
  function giveUp() {
    if (hold) setFailed(true);
    else missing.current();
  }
  useEffect(() => {
    if (src) return;
    if (hold) setFailed(true);
    else missing.current();
  }, [src, hold]);
  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) setReady(true);
  }, [src]);
  if (!src && !hold) return null;
  return (
    <span className={ready && !failed ? "photo-frame ready" : "photo-frame loading"} data-loading={ready && !failed ? "0" : "1"}>
      {failed || !src ? <span className="photo-fallback">Photo did not load</span> : (
        <img
          ref={imgRef}
          src={src}
          alt={altFor(photo)}
          referrerPolicy="no-referrer"
          onLoad={() => setReady(true)}
          onError={() => {
            setReady(false);
            if (index + 1 >= sources.length) {
              giveUp();
              return;
            }
            setIndex((current) => current + 1);
          }}
        />
      )}
    </span>
  );
}

function Thumb({ photo, onOpen, onMissing }: { photo: SitePhoto; onOpen: () => void; onMissing: () => void }) {
  const [gone, setGone] = useState(false);
  if (gone) return null;
  return (
    <figure className={photo.role === "listing" ? "listing" : "diligence"}>
      <button type="button" className="photo-shot" data-testid="photo-thumb" onClick={onOpen}>
        <Frame photo={photo} size="thumb" onMissing={() => { setGone(true); onMissing(); }} />
        <span className="photo-tag">{roleLabel(photo.role)}</span>
      </button>
    </figure>
  );
}

function photoKey(photo: SitePhoto, index: number) {
  return `${index}:${photo.role}:${photo.view_url || photo.file_id || ""}`;
}

type HeroMode = "street" | "photos" | "aerial";
type Slide = { photo: SitePhoto; index: number; key: string };

/** Gallery first. The full record then prefers aerial; Overview passes none, so Street View is next. */
function firstHero(showGallery: boolean, embed: string, aerial: string): HeroMode {
  if (showGallery) return "photos";
  if (aerial) return "aerial";
  if (embed) return "street";
  return "photos";
}

const OVERVIEW_LEAD = ["building", "street_level", "listing", "access_spare", "electrical"];

/** A ground-level or listing photo, when one is filed, so Overview does not open on an overhead shot. */
function overviewLead(slides: Slide[]): Slide | null {
  for (const role of OVERVIEW_LEAD) {
    const found = slides.find((item) => item.photo.role === role);
    if (found) return found;
  }
  return slides[0] || null;
}

export default function SitePhotos({ card, between, allowStreetEmbed = true, emptyNote = "", aerialUrl = "", siteKey = "", layout = "full" }: { card: PhotoCard; between?: ReactNode; allowStreetEmbed?: boolean; emptyNote?: string; aerialUrl?: string; siteKey?: string; layout?: "full" | "frame" }) {
  const frame = layout === "frame";
  const model = galleryModel(card);
  const embed = allowStreetEmbed && model.frontageUrl ? streetViewEmbedSrc(model.frontageUrl) : "";
  const deferred = isPhotoDeferred(card.status);
  const shownAerial = frame || deferred ? "" : aerialUrl;
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [missed, setMissed] = useState<ReadonlySet<string>>(() => new Set());
  const slideKey = model.slides.map((photo, index) => photoKey(photo, index)).join("|");
  useEffect(() => {
    setHidden(new Set());
    setMissed(new Set());
  }, [slideKey]);
  function hide(key: string) {
    setHidden((current) => {
      if (current.has(key)) return current;
      const next = new Set(current);
      next.add(key);
      return next;
    });
  }
  function missFrame(key: string) {
    setMissed((current) => {
      if (current.has(key)) return current;
      const next = new Set(current);
      next.add(key);
      return next;
    });
  }
  const slides = model.slides.flatMap((photo, index) => {
    const key = photoKey(photo, index);
    return hidden.has(key) ? [] : [{ photo, index, key }];
  });
  const statusLine = photoSetSummary(card.status, slides.map((item) => item.photo));
  const diligence = slides.filter((item) => item.photo.role !== "listing");
  const listing = slides.filter((item) => item.photo.role === "listing");
  const listingThumbs = listing.slice(0, LISTING_THUMB_CAP);
  const hiddenListing = Math.max(0, listing.length - listingThumbs.length);
  const [open, setOpen] = useState<number | null>(null);
  const [streetOpen, setStreetOpen] = useState(false);
  const [streetPainted, setStreetPainted] = useState(false);
  const [hero, setHero] = useState<HeroMode>(firstHero(model.showGallery, embed, shownAerial));
  const [streetFailed, setStreetFailed] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const streetRef = useRef<HTMLDialogElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open == null) {
      if (dialog.open) dialog.close();
      return;
    }
    if (!dialog.open) dialog.showModal();
  }, [open]);
  useEffect(() => {
    if (!siteKey) return;
    setHero(firstHero(model.showGallery, embed, shownAerial));
  }, [siteKey, model.showGallery, embed, shownAerial]);
  useEffect(() => {
    if (hero === "street" && !embed) setHero(firstHero(model.showGallery, embed, shownAerial));
    if (hero === "aerial" && !shownAerial) setHero(firstHero(model.showGallery, embed, shownAerial));
    if (hero === "photos" && !slides.length && !model.showGallery && (embed || shownAerial)) setHero(firstHero(false, embed, shownAerial));
  }, [hero, embed, shownAerial, slides.length, model.showGallery]);
  useEffect(() => {
    if (hero !== "street" || !embed) {
      setStreetFailed(false);
      return;
    }
    let opened = false;
    const timer = window.setTimeout(() => {
        if (!opened) {
        const usable = frame ? model.slides.length - missed.size : slides.length;
        if (usable > 0) setHero("photos");
        else if (shownAerial) setHero("aerial");
        else setStreetFailed(true);
      }
    }, 8000);
    const node = frameRef.current;
    const onLoad = () => {
      opened = true;
      setStreetFailed(false);
    };
    node?.addEventListener("load", onLoad);
    return () => {
      window.clearTimeout(timer);
      node?.removeEventListener("load", onLoad);
    };
  }, [hero, embed, slides.length, shownAerial, frame, model.slides.length, missed.size]);
  useEffect(() => {
    if (!streetOpen) setStreetPainted(false);
  }, [streetOpen]);
  useEffect(() => {
    const dialog = streetRef.current;
    if (!dialog) return;
    if (!streetOpen) {
      if (dialog.open) dialog.close();
      return;
    }
    if (!dialog.open) dialog.showModal();
  }, [streetOpen]);

  const credits = Array.from(new Set(slides.map((item) => item.photo.attribution || esriCredit(item.photo)).filter(Boolean)));
  const slide = open != null ? slides[open]?.photo : null;
  const slideCredit = slide ? (slide.attribution || esriCredit(slide)) : "";
  const both = diligence.length > 0 && (listingThumbs.length > 0 || hiddenListing > 0);

  function step(delta: number) {
    setOpen((current) => {
      if (current == null) return current;
      const next = current + delta;
      if (next < 0 || next >= slides.length) return current;
      return next;
    });
  }

  function openAt(key: string) {
    if (frame && missed.has(key)) return;
    const index = slides.findIndex((item) => item.key === key);
    if (index >= 0) setOpen(index);
  }

  const filed = model.slides.map((photo, index) => ({ photo, index, key: photoKey(photo, index) }));
  const frameSlides = filed.filter((item) => !missed.has(item.key));
  const lead = frame ? (overviewLead(frameSlides) || frameSlides[0] || null) : (slides[0] || null);
  const leadKey = lead?.key || "";
  const quietEmpty = frame ? (model.showGallery ? "Site photos did not load" : "No site photos yet") : (emptyNote || "No street view or photos on file");

  function openLead() {
    setHero("photos");
    if (lead) openAt(lead.key);
    else if (!frame && slides.length) setOpen(0);
  }

  useEffect(() => {
    if (!frame || hero !== "photos" || leadKey || !embed) return;
    setHero("street");
  }, [frame, hero, leadKey, embed]);
  useEffect(() => {
    if (!frame || open == null) return;
    if (!frameSlides.length) {
      setOpen(null);
      return;
    }
    const key = slides[open]?.key;
    if (key && missed.has(key)) {
      const index = slides.findIndex((item) => item.key === frameSlides[0].key);
      if (index >= 0) setOpen(index);
    }
  }, [frame, open, frameSlides, missed, slides]);

  function expandHero() {
    if (hero === "street" && embed) {
      setStreetOpen(true);
      return;
    }
    openLead();
  }

  if (deferred) return <section className="site-photos"><p className="note" data-testid="photo-empty">Photo review is deferred on this record.</p>{between}</section>;
  if (frame && !embed && !frameSlides.length) return <section className="site-photos" aria-label="Site picture"><p className="note" data-testid="photo-empty">{quietEmpty}</p>{between}</section>;
  if (!frame && streetFailed && !slides.length && !shownAerial) return (
    <section className="site-photos"><p className="note">Street View unavailable. <a className="text-link" href={model.frontageUrl} target="_blank" rel="noopener noreferrer">Open in Maps</a></p>{between}</section>
  );
  if (!frame && (!model.visible || (!slides.length && !embed)) && !shownAerial) {
    if (emptyNote) {
      return (
        <section className="site-photos">
          <p className="note" data-testid="photo-empty">{emptyNote}</p>
          {between}
        </section>
      );
    }
    return (
      <section className="site-photos">
        <p className="note" data-testid="photo-empty">No imagery on file</p>
        {between}
      </section>
    );
  }
  return (
    <section className={frame ? "site-photos card-hero overview-frame" : "site-photos card-hero"} data-testid={frame ? "overview-hero" : "site-photos"} aria-label={frame ? "Site picture" : undefined}>
      <div className="hero-slot">
        <div className="hero-frame">
          {embed && hero === "street" && !streetFailed ? (
            <iframe
              ref={frameRef}
              title="Street View"
              data-testid={frame ? "overview-street-frame" : "street-view-frame"}
              src={embed}
              loading="lazy"
              referrerPolicy="no-referrer-when-downgrade"
              allowFullScreen
            />
          ) : null}
          {streetFailed && hero === "street" ? (
            <p className="map-fail" role="alert" data-testid="street-view-error">
              Street View did not open.{" "}
              <a className="text-link" href={model.frontageUrl} target="_blank" rel="noopener noreferrer">Open Street View ↗</a>
            </p>
          ) : null}
          {hero === "aerial" && shownAerial ? (
            <>
              <img className="hero-aerial" data-testid="aerial-thumb" src={shownAerial} alt="" />
              <span className="aerial-credit">Esri</span>
            </>
          ) : null}
          {hero === "photos" && lead ? (
            <button type="button" className="hero-still" onClick={() => openAt(lead.key)}>
              <Frame key={lead.key} photo={lead.photo} size="full" onMissing={() => { if (frame) missFrame(lead.key); else hide(lead.key); }} />
            </button>
          ) : null}
          {!embed && !slides.length && hero !== "aerial" ? (
            frame ? <p className="note" data-testid="photo-empty">{quietEmpty}</p> : <div className="empty-hero"><p>{quietEmpty}</p></div>
          ) : null}
        </div>
        <div className="hero-chrome">
          <div className="hero-tabs" role="tablist" aria-label="Site view">
            {embed ? <button type="button" role="tab" aria-selected={hero === "street"} className={hero === "street" ? "chip on" : "chip"} onClick={() => setHero("street")}>Street View</button> : null}
            {shownAerial ? <button type="button" role="tab" aria-selected={hero === "aerial"} className={hero === "aerial" ? "chip on" : "chip"} data-testid="aerial-tab" onClick={() => setHero("aerial")}>Aerial</button> : null}
            {(frame ? frameSlides.length : slides.length) ? (
              <button type="button" role="tab" aria-selected={hero === "photos"} className={hero === "photos" ? "chip on" : "chip"} data-testid="photo-tab" onClick={frame ? () => { if (frameSlides.length) setHero("photos"); } : openLead}>
                Photos · {frame ? frameSlides.length : slides.length}
              </button>
            ) : null}
          </div>
          {(hero === "street" && embed) || (hero === "photos" && slides.length) ? (
            <button type="button" className="hero-expand" data-testid={frame ? "overview-expand" : "hero-expand"} aria-label={hero === "street" && embed ? "Expand Street View" : "Expand photos"} onClick={expandHero}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4H4v4M16 4h4v4M8 20H4v-4M16 20h4v-4" /></svg>
            </button>
          ) : null}
          {credits.length ? (
            <button className="hero-info" type="button" aria-expanded={sourcesOpen} aria-label="Sources" onClick={() => setSourcesOpen((value) => !value)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
            </button>
          ) : null}
          {sourcesOpen && credits.length ? (
            <div className="hero-sources" role="note">
              {credits.map((credit) => <p key={credit} className="photo-credit" data-testid="photo-attribution">{credit}</p>)}
            </div>
          ) : null}
        </div>
      </div>
      {embed ? (
        <dialog
          ref={streetRef}
          className="street-dialog"
          aria-label="Street View"
          data-testid="street-dialog"
          onClose={() => setStreetOpen(false)}
          onClick={(event) => {
            if (event.target === event.currentTarget) setStreetOpen(false);
          }}
        >
          {streetOpen ? (
            <div className="street-stage">
              {streetPainted ? null : <p className="street-loading">Opening Street View</p>}
              <iframe className={streetPainted ? undefined : "street-pending"} title="Street View expanded" src={embed} referrerPolicy="no-referrer-when-downgrade" allowFullScreen onLoad={() => setStreetPainted(true)} />
              <div className="photo-nav">
                <span>Street View</span>
                <button type="button" className="close" aria-label="Close Street View" onClick={() => setStreetOpen(false)}><span aria-hidden="true">×</span></button>
              </div>
            </div>
          ) : null}
        </dialog>
      ) : null}
      {frame ? null : between}
      {frame ? null : (
      <div className="photo-rest">
      {statusLine ? <p className="photo-status" data-testid="photo-status" title="Photo set on file: the site photos and listing photos shown below.">{statusLine}</p> : null}
      {slides.length ? (
        <>
          {diligence.length ? (
            <div className="photo-group">
              {both ? <h3>Site photos</h3> : null}
              <div className="photo-grid">
                {diligence.map((item) => (
                  <Thumb key={item.key} photo={item.photo} onOpen={() => openAt(item.key)} onMissing={() => hide(item.key)} />
                ))}
              </div>
            </div>
          ) : null}
          {listingThumbs.length || hiddenListing ? (
            <div className="photo-group listing">
              <h3>Listing</h3>
              <div className="photo-grid">
                {listingThumbs.map((item) => (
                  <Thumb key={item.key} photo={item.photo} onOpen={() => openAt(item.key)} onMissing={() => hide(item.key)} />
                ))}
                {hiddenListing > 0 ? (
                  <button
                    type="button"
                    className="photo-more"
                    data-testid="photo-more"
                    onClick={() => setOpen(diligence.length + listingThumbs.length)}
                  >
                    +{hiddenListing} more
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      ) : null}
      </div>
      )}
      {slides.length ? (
          <dialog
            ref={dialogRef}
            className="photo-dialog"
            aria-label="Site photos"
            onClose={() => setOpen(null)}
            onClick={(event) => {
              if (event.target === event.currentTarget) setOpen(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight") {
                event.preventDefault();
                step(1);
              } else if (event.key === "ArrowLeft") {
                event.preventDefault();
                step(-1);
              }
            }}
          >
            {slide ? (
              <div className="photo-stage">
                <Frame key={`${slide.role}-${slide.file_id || slide.view_url}-full`} hold={frame} photo={slide} size="full" onMissing={() => { if (!frame && open != null) hide(slides[open]?.key || ""); }} />
                <figcaption>
                  <span className={`photo-tag ${slide.role === "listing" ? "listing" : "diligence"}`}>{roleLabel(slide.role)}</span>
                  <p data-testid="photo-caption">{slide.caption || roleLabel(slide.role)}</p>
                  {slideCredit && slideCredit !== slide.caption ? <p className="photo-credit" data-testid="photo-attribution">{slideCredit}</p> : null}
                  <div className="photo-nav">
                    <button type="button" onClick={() => step(-1)} disabled={open === 0} className="menu-item">Previous</button>
                    <span>{(open ?? 0) + 1} of {slides.length}</span>
                    <button type="button" onClick={() => step(1)} disabled={open === slides.length - 1} className="menu-item">Next</button>
                    <button type="button" className="close" aria-label="Close photos" onClick={() => setOpen(null)}><span aria-hidden="true">×</span></button>
                  </div>
                </figcaption>
              </div>
            ) : null}
          </dialog>
      ) : null}
    </section>
  );
}
