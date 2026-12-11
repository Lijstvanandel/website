import React, { useState, useEffect, useMemo } from "react";
import { MapContainer, TileLayer, Marker, Popup, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import { MapPin, Navigation, Calendar, Lock, CheckCircle2 } from "lucide-react";

import "leaflet/dist/leaflet.css";
import { Button } from "@/components/ui/button";
import { extractCity, cn } from "@/lib/utils";
import { safeJson } from "@/lib/api";
import { usePartySettings } from "@/context/PartySettingsContext";

// Custom Leaflet DivIcon for searched / clicked address
const searchedAddressIcon = L.divIcon({
  className: "custom-searched-marker",
  html: `
    <div style="transform: translate(-50%, -100%); display: flex; flex-direction: column; align-items: center;">
      <div style="background: linear-gradient(135deg, #fde047, #EAB308); width: 38px; height: 38px; border-radius: 50% 50% 50% 0; transform: rotate(-45deg); border: 2px solid #ffffff; box-shadow: 0 4px 14px rgba(0,0,0,0.6); display: flex; align-items: center; justify-content: center;">
        <div style="transform: rotate(45deg); color: #143627; font-size: 16px; font-weight: 800; line-height: 1;">📍</div>
      </div>
      <div style="width: 12px; height: 5px; background: rgba(0,0,0,0.45); border-radius: 50%; margin-top: 3px; filter: blur(1px);"></div>
    </div>
  `,
  iconSize: [38, 46],
  iconAnchor: [0, 0],
  popupAnchor: [0, -46],
});

// Custom Leaflet DivIcon for agenda events (OSL teardrop marker)
const eventMarkerIcon = L.divIcon({
  className: "custom-event-marker",
  html: `
    <div style="position: relative; width: 44px; height: 60px; display: flex; flex-direction: column; align-items: center; justify-content: flex-end;">
      <img
        src="/assets/map-marker.webp?v=osl2"
        alt="OSL Evenement"
        onerror="this.onerror=null;this.src='/assets/map-marker.png?v=osl2';"
        style="width: 44px; height: 60px; object-fit: contain; display: block; filter: drop-shadow(0 4px 8px rgba(0,0,0,0.45)); transition: transform 0.2s ease;"
      />
      <div style="position: absolute; bottom: -2px; width: 14px; height: 4px; background: rgba(0,0,0,0.38); border-radius: 50%; filter: blur(1.5px); pointer-events: none;"></div>
    </div>
  `,
  iconSize: [44, 60],
  iconAnchor: [22, 60],
  popupAnchor: [0, -58],
});

// Slightly larger highlighted OSL marker when an event is actively selected
const selectedEventMarkerIcon = L.divIcon({
  className: "custom-event-marker",
  html: `
    <div style="position: relative; width: 52px; height: 71px; display: flex; flex-direction: column; align-items: center; justify-content: flex-end;">
      <img
        src="/assets/map-marker.webp?v=osl2"
        alt="Geselecteerd OSL Evenement"
        onerror="this.onerror=null;this.src='/assets/map-marker.png?v=osl2';"
        style="width: 52px; height: 71px; object-fit: contain; display: block; filter: drop-shadow(0 0 6px rgba(234,179,8,0.75)) drop-shadow(0 6px 12px rgba(0,0,0,0.55));"
      />
      <div style="position: absolute; bottom: -2px; width: 16px; height: 5px; background: rgba(0,0,0,0.45); border-radius: 50%; filter: blur(1.5px); pointer-events: none;"></div>
    </div>
  `,
  iconSize: [52, 71],
  iconAnchor: [26, 71],
  popupAnchor: [0, -68],
});

// Helper component to smoothly move map
function ChangeMapView({ center, zoom }: { center: [number, number]; zoom?: number }) {
  const map = useMap();
  useEffect(() => {
    if (center && !isNaN(center[0]) && !isNaN(center[1])) {
      map.flyTo(center, zoom || 14, { duration: 1.2 });
    }
  }, [center, zoom, map]);
  return null;
}

// Invalidate size on initial mount to prevent grey tiles
function InvalidateSize() {
  const map = useMap();
  useEffect(() => {
    const timer = setTimeout(() => {
      map.invalidateSize();
    }, 200);
    return () => clearTimeout(timer);
  }, [map]);
  return null;
}

// Click handler to drop a marker anywhere by clicking on the map
function MapClickHandler({ onMapClick }: { onMapClick: (lat: number, lng: number) => void }) {
  useMapEvents({
    click(e) {
      onMapClick(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
}

export interface AgendaEventLocation {
  id: string;
  title: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  address: string;
  city?: string;
  fullAddress?: string;
  isAttending?: boolean;
  lat?: number;
  lng?: number;
  isPublic?: boolean;
  isCancelled?: boolean;
}

interface AgendaMapProps {
  events?: AgendaEventLocation[];
  selectedEventId?: string;
  onSelectEvent?: (eventId: string) => void;
  className?: string;
}

function createPartyPinIcon(primaryHex: string, accentHex: string, selected = false): L.DivIcon {
  const size = selected ? 44 : 36;
  const safePrimary = /^#[0-9a-fA-F]{6}$/.test(primaryHex) ? primaryHex : "#143627";
  const safeAccent = /^#[0-9a-fA-F]{6}$/.test(accentHex) ? accentHex : "#EAB308";
  return L.divIcon({
    className: "custom-event-marker",
    html: `
      <div style="transform: translate(-50%, -100%); display: flex; flex-direction: column; align-items: center;">
        <div style="background: ${safePrimary}; width: ${size}px; height: ${size}px; border-radius: 50% 50% 50% 0; transform: rotate(-45deg); border: 2.5px solid ${safeAccent}; box-shadow: ${selected ? "0 0 10px " + safeAccent + "," : ""} 0 4px 12px rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center;">
          <div style="transform: rotate(45deg); width: 10px; height: 10px; border-radius: 50%; background: ${safeAccent};"></div>
        </div>
        <div style="width: 12px; height: 4px; background: rgba(0,0,0,0.38); border-radius: 50%; margin-top: 3px; filter: blur(1px);"></div>
      </div>
    `,
    iconSize: [size, size + 8],
    iconAnchor: [0, 0],
    popupAnchor: [0, -(size + 8)],
  });
}

export const AgendaMap: React.FC<AgendaMapProps> = ({
  events = [],
  selectedEventId,
  onSelectEvent,
  className,
}) => {
  const { settings: party, isDefaultOsl } = usePartySettings();
  const defaultCenter: [number, number] = useMemo(() => {
    const lat = Number.isFinite(party.mapCenterLat) ? party.mapCenterLat : 52.7885;
    const lng = Number.isFinite(party.mapCenterLng) ? party.mapCenterLng : 6.1172;
    return [lat, lng];
  }, [party.mapCenterLat, party.mapCenterLng]);

  const activeEventMarkerIcon = useMemo(
    () => (isDefaultOsl ? eventMarkerIcon : createPartyPinIcon(party.primaryColor, party.accentColor, false)),
    [isDefaultOsl, party.primaryColor, party.accentColor]
  );
  const activeSelectedMarkerIcon = useMemo(
    () => (isDefaultOsl ? selectedEventMarkerIcon : createPartyPinIcon(party.primaryColor, party.accentColor, true)),
    [isDefaultOsl, party.primaryColor, party.accentColor]
  );

  const [activeMarker, setActiveMarker] = useState<{
    lat: number;
    lng: number;
    label: string;
    isCustomClick?: boolean;
  } | null>(null);
  const [mapCenter, setMapCenter] = useState<[number, number]>(defaultCenter);
  const [mapZoom, setMapZoom] = useState<number>(12);
  const [resolvedEvents, setResolvedEvents] = useState<AgendaEventLocation[]>([]);

  // Automatically re-center map when party settings / municipality coordinates change
  useEffect(() => {
    if (!selectedEventId) {
      setMapCenter(defaultCenter);
      setMapZoom(12);
    }
  }, [defaultCenter, selectedEventId]);

  // Geocode an address string using server endpoint or OSM fallback
  const geocodeAddress = async (query: string): Promise<{ lat: number; lng: number; displayName: string } | null> => {
    if (!query.trim()) return null;
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(query)}`);
      if (res.ok) {
        const data = await safeJson(res, null);
        if (data && typeof data.lat === "number" && typeof data.lng === "number") {
          return {
            lat: data.lat,
            lng: data.lng,
            displayName: data.displayName || query,
          };
        }
      }
    } catch (e) {
      console.warn("Geocode error via server proxy, trying direct lookup", e);
    }

    // Direct Nominatim fallback
    try {
      let q = query.trim();
      const muni = party.municipalityName || "Steenwijkerland";
      if (!q.toLowerCase().includes(muni.toLowerCase()) && !q.toLowerCase().includes("nederland")) {
        q += `, ${muni}, Nederland`;
      }
      const directRes = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&limit=1`
      );
      if (directRes.ok) {
        const directData = await safeJson(directRes, []);
        if (Array.isArray(directData) && directData.length > 0) {
          return {
            lat: parseFloat(directData[0].lat),
            lng: parseFloat(directData[0].lon),
            displayName: directData[0].display_name,
          };
        }
      }
    } catch (e) {
      console.error("Direct geocoding error:", e);
    }

    return null;
  };

  // Handle map click to drop marker
  const handleMapClick = async (lat: number, lng: number) => {
    setActiveMarker({
      lat,
      lng,
      label: `Geprikt punt: ${lat.toFixed(4)}, ${lng.toFixed(4)}`,
      isCustomClick: true,
    });
    setMapCenter([lat, lng]);

    // Reverse lookup displayName
    try {
      const revRes = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`
      );
      if (revRes.ok) {
        const revData = await safeJson(revRes, null);
        if (revData && revData.display_name) {
          const shortAddress = revData.display_name.split(",").slice(0, 3).join(",");
          setActiveMarker({
            lat,
            lng,
            label: shortAddress,
            isCustomClick: true,
          });
        }
      }
    } catch (e) {
      console.debug("Reverse lookup note:", e);
    }
  };

  // Pre-resolve coordinates for events that have an address
  useEffect(() => {
    let isMounted = true;

    async function resolveAllEvents() {
      const updated: AgendaEventLocation[] = [];
      for (const ev of events) {
        const lookupQuery = ev.city || extractCity(ev.address) || party.mapCenterName || party.municipalityName;

        // If event already has lat/lng, keep it
        if (ev.lat && ev.lng) {
          updated.push(ev);
          continue;
        }

        // Try geocode of the place or city
        const res = await geocodeAddress(lookupQuery);
        if (res && isMounted) {
          updated.push({
            ...ev,
            lat: res.lat,
            lng: res.lng,
          });
        } else {
          updated.push(ev);
        }
      }
      if (isMounted) {
        setResolvedEvents(updated);
      }
    }

    if (events.length > 0) {
      resolveAllEvents();
    } else {
      setResolvedEvents([]);
    }

    return () => {
      isMounted = false;
    };
  }, [events]);

  // When selectedEventId changes, center map on that event
  useEffect(() => {
    if (selectedEventId) {
      const ev = resolvedEvents.find((e) => e.id === selectedEventId);
      if (ev) {
        if (ev.lat && ev.lng) {
          setMapCenter([ev.lat, ev.lng]);
          setMapZoom(15);
          setActiveMarker({
            lat: ev.lat,
            lng: ev.lng,
            label: ev.isAttending
              ? `${ev.title} — ${ev.fullAddress || ev.address}`
              : `${ev.title} — Plaats: ${ev.city || extractCity(ev.address)}`,
            isCustomClick: false,
          });
        }
      }
    }
  }, [selectedEventId, resolvedEvents]);

  // Reset to configured municipality center
  const resetToCenter = () => {
    setMapCenter(defaultCenter);
    setMapZoom(12);
  };

  return (
    <div className={cn("bg-card border border-border rounded-xl overflow-hidden shadow-lg", className || "mb-12")}>
      {/* Top Header Bar without Search Bar */}
      <div className="p-4 md:p-6 bg-secondary/50 border-b border-border">
        <div className="flex flex-col md:flex-row gap-4 justify-between items-start md:items-center">
          <div>
            <div className="text-[10px] uppercase tracking-[0.25em] text-accent font-semibold flex items-center gap-1.5 mb-1">
              <MapPin className="w-3.5 h-3.5" /> Interactieve Kaart
            </div>
            <h3 className="font-display text-2xl text-foreground">Evenementen in {party.municipalityName}</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Bekijk de locaties van onze bijeenkomsten en raadsactiviteiten op de kaart.
            </p>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={resetToCenter}
            className="text-xs border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground"
          >
            <Navigation className="w-3.5 h-3.5 mr-1.5" /> Centrum {party.mapCenterName || party.municipalityName}
          </Button>
        </div>

        {activeMarker && (
          <div className="mt-3 text-xs flex items-center gap-2 text-accent bg-accent/10 py-1.5 px-3 rounded border border-accent/20">
            <span className="font-semibold">Locatie:</span>
            <span className="truncate text-foreground/90">{activeMarker.label}</span>
          </div>
        )}
      </div>

      {/* Leaflet Map Canvas */}
      <div className="relative w-full h-[380px] sm:h-[440px] md:h-[500px] flex-1 z-0">
        <MapContainer
          center={defaultCenter}
          zoom={12}
          scrollWheelZoom={true}
          className="w-full h-full"
          style={{ minHeight: "100%", zIndex: 0 }}
        >
          <InvalidateSize />
          <ChangeMapView center={mapCenter} zoom={mapZoom} />
          <MapClickHandler onMapClick={handleMapClick} />

          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />

          {/* Clicked Address Marker */}
          {activeMarker && activeMarker.isCustomClick && (
            <Marker
              position={[activeMarker.lat, activeMarker.lng]}
              icon={searchedAddressIcon}
            >
              <Popup className="custom-leaflet-popup">
                <div className="p-1 text-xs">
                  <div className="font-semibold text-accent mb-1 flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5" /> Gekozen Punt
                  </div>
                  <div className="text-foreground leading-snug">{activeMarker.label}</div>
                  <div className="text-[10px] text-muted-foreground mt-1">
                    {activeMarker.lat.toFixed(5)}, {activeMarker.lng.toFixed(5)}
                  </div>
                </div>
              </Popup>
            </Marker>
          )}

          {/* Markers for Agenda Events */}
          {resolvedEvents.map((ev) => {
            if (!ev.lat || !ev.lng) return null;
            const eventCity = ev.city || extractCity(ev.address);
            const isSelected = selectedEventId === ev.id;

            return (
              <Marker
                key={ev.id}
                position={[ev.lat, ev.lng]}
                icon={isSelected ? activeSelectedMarkerIcon : activeEventMarkerIcon}
                zIndexOffset={isSelected ? 500 : 0}
                eventHandlers={{
                  click: () => {
                    if (onSelectEvent) onSelectEvent(ev.id);
                  },
                }}
              >
                <Popup className="custom-leaflet-popup">
                  <div className="p-1.5 text-xs min-w-[210px]">
                    <div className="font-display text-base text-accent mb-1 leading-tight">{ev.title}</div>
                    {ev.date && (
                      <div className="text-muted-foreground flex items-center gap-1 mb-1">
                        <Calendar className="w-3 h-3 text-accent" /> {ev.date}
                        {ev.startTime && ` • ${ev.startTime}`}
                      </div>
                    )}
                    <div className="text-foreground flex items-start gap-1 font-medium mt-1.5 border-t border-border/50 pt-1.5">
                      <MapPin className="w-3.5 h-3.5 text-accent shrink-0 mt-0.5" />
                      {ev.isAttending ? (
                        <div>
                          <span className="font-semibold">{ev.fullAddress || ev.address}</span>
                          <span className="text-[10px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 font-normal mt-0.5">
                            <CheckCircle2 className="w-3 h-3" /> Aangemeld via ledenportaal
                          </span>
                        </div>
                      ) : (
                        <div>
                          <span className="font-semibold">Plaats: {eventCity}</span>
                          <span className="text-[10px] text-muted-foreground flex items-center gap-1 font-normal mt-0.5">
                            <Lock className="w-3 h-3 text-accent" />{" "}
                            {ev.isPublic
                              ? "Adres zichtbaar na aanmelden via ledenportaal of e-mail"
                              : "Adres zichtbaar na aanmelden via ledenportaal"}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                </Popup>
              </Marker>
            );
          })}
        </MapContainer>
      </div>

      {/* Footer Info Strip */}
      <div className="px-6 py-3 bg-secondary/30 border-t border-border flex flex-wrap items-center justify-between gap-4 text-xs text-muted-foreground">
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1.5">
            {isDefaultOsl ? (
              <img
                src="/assets/map-marker.webp?v=osl2"
                alt=""
                aria-hidden="true"
                onError={(e) => {
                  (e.currentTarget as HTMLImageElement).src = "/assets/map-marker.png?v=osl2";
                }}
                className="w-4 h-5 object-contain shrink-0"
              />
            ) : (
              <span
                aria-hidden="true"
                className="w-3 h-3 rounded-full border shrink-0"
                style={{ backgroundColor: party.primaryColor, borderColor: party.accentColor }}
              />
            )}
            Bijeenkomsten & evenementen
          </span>
        </div>
        <div>Gemeente {party.municipalityName} • OpenStreetMap</div>
      </div>
    </div>
  );
};

export default AgendaMap;

