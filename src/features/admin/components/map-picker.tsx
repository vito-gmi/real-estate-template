"use client";

import { useEffect, useRef } from "react";
import type { Map as MapLibreMap, Marker as MapLibreMarker } from "maplibre-gl";
import { useTranslations } from "next-intl";
import { clientEnv } from "@/env";
import type { MapFocus } from "@/features/locations/options";

/**
 * Click-to-place coordinate picker.
 *
 * Typing latitude and longitude by hand is error-prone and impossible to verify
 * at a glance; dragging a pin is neither. MapLibre is loaded dynamically so the
 * listing form stays light for the majority of edits that never open this tab.
 *
 * The pin only appears once there is a position, so an empty field never looks
 * like a chosen spot. `focus` is where to look: the map opens there when there
 * is no pin, and flies there whenever it changes — choosing "Sandanski" in the
 * location field brings the map to Sandanski, ready for a click.
 */
export function MapPicker({
  lat,
  lng,
  onChange,
  focus,
}: {
  lat: number | undefined;
  lng: number | undefined;
  onChange: (position: { lat: number; lng: number }) => void;
  focus?: MapFocus | null;
}) {
  const t = useTranslations("admin");
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<MapLibreMarker | null>(null);
  const placeMarkerRef = useRef<((lng: number, lat: number) => void) | null>(null);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const hasPin = lat !== undefined && lng !== undefined;
  // Read once at mount; later changes are applied imperatively below.
  const initial = useRef({ lat, lng, focus });

  useEffect(() => {
    if (!containerRef.current) return;
    let cancelled = false;

    void (async () => {
      const { createMap, Marker, NavigationControl } = await import(
        "@/lib/maplibre-map"
      );
      if (cancelled || !containerRef.current) return;

      const start = initial.current;
      const pinned = start.lat !== undefined && start.lng !== undefined;
      // Sofia, as a sensible default view for a Bulgarian agency.
      const center: [number, number] = pinned
        ? [start.lng!, start.lat!]
        : start.focus
          ? [start.focus.lng, start.focus.lat]
          : [23.3219, 42.6977];

      const instance = createMap(containerRef.current, {
        style: clientEnv.NEXT_PUBLIC_MAP_STYLE_URL,
        center,
        zoom: pinned ? 15 : (start.focus?.zoom ?? 11),
      });
      instance.addControl(new NavigationControl({ showCompass: false }), "top-right");

      const report = (position: { lat: number; lng: number }) =>
        onChangeRef.current({
          lat: Number(position.lat.toFixed(6)),
          lng: Number(position.lng.toFixed(6)),
        });

      placeMarkerRef.current = (markerLng, markerLat) => {
        if (!markerRef.current) {
          const marker = new Marker({ color: "#2f4f7f", draggable: true });
          marker.on("dragend", () => report(marker.getLngLat()));
          markerRef.current = marker;
        }
        markerRef.current.setLngLat([markerLng, markerLat]).addTo(instance);
      };
      if (pinned) placeMarkerRef.current(start.lng!, start.lat!);

      instance.on("click", (event) => {
        placeMarkerRef.current?.(event.lngLat.lng, event.lngLat.lat);
        report(event.lngLat);
      });

      mapRef.current = instance;
    })();

    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
      markerRef.current = null;
      placeMarkerRef.current = null;
    };
  }, []);

  // Coordinates typed into the inputs (or cleared) move the pin.
  useEffect(() => {
    if (!mapRef.current) return;
    if (hasPin) placeMarkerRef.current?.(lng!, lat!);
    else {
      markerRef.current?.remove();
      markerRef.current = null;
    }
  }, [hasPin, lat, lng]);

  // A new location was chosen: go and look at it.
  const focusKey = focus ? `${focus.lat},${focus.lng},${focus.zoom}` : "";
  const lastFocus = useRef(focusKey);
  useEffect(() => {
    if (focusKey === lastFocus.current) return;
    lastFocus.current = focusKey;
    if (focus && mapRef.current) {
      mapRef.current.flyTo({ center: [focus.lng, focus.lat], zoom: focus.zoom, essential: true });
    }
  }, [focusKey, focus]);

  return (
    <div className="space-y-2">
      <div
        ref={containerRef}
        className="h-80 w-full overflow-hidden rounded-card border border-line bg-surface-sunken"
      />
      <p className="text-xs text-ink-subtle">{t("fields.pickOnMap")}</p>
    </div>
  );
}
