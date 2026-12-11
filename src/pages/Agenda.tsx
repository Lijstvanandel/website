import { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Calendar, MapPin, Clock, ArrowRight, BookOpen, Share2, Lock, CheckCircle2, History } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { usePartySettings } from "@/context/PartySettingsContext";
import { toast } from "sonner";
import { AgendaMap, AgendaEventLocation } from "@/components/AgendaMap";
import { AgendaCalendar } from "@/components/AgendaCalendar";
import { EventItem } from "@/data/events";
import { extractCity, isEventExpired } from "@/lib/utils";
import { ShareDialog } from "@/components/ShareDialog";
import { GuestEventRegistrationModal } from "@/components/GuestEventRegistrationModal";

export default function Agenda() {
  const { settings: party } = usePartySettings();
  const [events, setEvents] = useState<EventItem[]>([]);
  const [showExpired, setShowExpired] = useState<boolean>(false);
  const [selectedEventId, setSelectedEventId] = useState<string | undefined>(undefined);
  const { isAuthenticated, token } = useAuth();
  const navigate = useNavigate();

  // Guest Registration Modal state
  const [guestModalOpen, setGuestModalOpen] = useState<boolean>(false);
  const [selectedGuestEvent, setSelectedGuestEvent] = useState<EventItem | null>(null);

  // Share Dialog state
  const [shareDialogOpen, setShareDialogOpen] = useState<boolean>(false);
  const [shareData, setShareData] = useState<{
    title: string;
    description?: string;
    url?: string;
    imageUrl?: string;
  }>({
    title: "",
    description: "",
    url: "",
    imageUrl: "",
  });

  useEffect(() => {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    fetch("/api/events?includeExpired=true", { headers })
      .then((res) => (res.ok ? res.json().catch(() => []) : []))
      .then((data) => {
        if (Array.isArray(data)) {
          setEvents(data);
        }
      })
      .catch((err) => console.error("Error fetching agenda:", err));
  }, [token]);

  const handleAttend = async (item: EventItem) => {
    if (item.isCancelled) return;

    if (item.isAttending) {
      if (item.ticketCode) {
        navigate(`/ticket/${item.ticketCode}`);
      } else {
        toast.info("U bent al aangemeld voor dit evenement.");
      }
      return;
    }

    if (isAuthenticated) {
      try {
        const res = await fetch(`/api/events/${item.id}/attend`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          setEvents((prev) =>
            prev.map((ev) =>
              ev.id === item.id
                ? {
                    ...ev,
                    isAttending: true,
                    ticketCode: data.ticketCode,
                    address: data.fullAddress || ev.address,
                    fullAddress: data.fullAddress || ev.address,
                  }
                : ev
            )
          );
          toast.success("Goed dat u komt! Uw digitale ticket met QR-code is naar uw e-mailadres verzonden.");
        } else {
          const data = await res.json().catch(() => ({}));
          toast.error(data.error || "Aanmelden mislukt");
        }
      } catch {
        toast.error("Fout bij aanmelden");
      }
      return;
    }

    // Niet ingelogde bezoeker
    if (item.isPublic) {
      // Publiek evenement: open direct de gast-registratie pop-up (zonder account verplichting)
      setSelectedGuestEvent(item);
      setGuestModalOpen(true);
    } else {
      // Besloten evenement: inloggen vereist
      toast.info("Dit evenement is besloten voor leden. Log in op het ledenportaal om u aan te melden.");
      navigate("/login");
    }
  };

  const handleGuestRegistrationSuccess = (result: { ticketCode: string; fullAddress?: string }) => {
    if (selectedGuestEvent) {
      setEvents((prev) =>
        prev.map((ev) =>
          ev.id === selectedGuestEvent.id
            ? {
                ...ev,
                isAttending: true,
                ticketCode: result.ticketCode,
                address: result.fullAddress || ev.address,
                fullAddress: result.fullAddress || ev.address,
              }
            : ev
        )
      );
    }
  };

  const handleShareEvent = (event: EventItem) => {
    const url = `${window.location.origin}/agenda/${event.id}`;
    const cleanDesc = event.shortDescription || (event.description ? event.description.replace(/<[^>]*>/g, '').slice(0, 160) : "");
    setShareData({
      title: `${event.title} | Agenda ${party.partyName}`,
      description: cleanDesc,
      url,
      imageUrl: event.thumbnailUrl || event.backgroundUrl || event.headerUrl || event.image,
    });
    setShareDialogOpen(true);
  };

  // Partition into upcoming (soonest first) and expired (most recent first)
  const upcomingEvents = events
    .filter((ev) => !isEventExpired(ev))
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  const expiredEvents = events
    .filter((ev) => isEventExpired(ev))
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const displayedEvents = showExpired ? [...upcomingEvents, ...expiredEvents] : upcomingEvents;

  // Convert events to map format
  const mapEvents: AgendaEventLocation[] = displayedEvents
    .filter((ev) => isAuthenticated || ev.isPublic)
    .map((ev) => ({
      id: ev.id,
      title: ev.title,
      date: ev.date,
      startTime: ev.startTime,
      endTime: ev.endTime,
      address: ev.address || "",
      city: ev.city || extractCity(ev.address),
      fullAddress: ev.fullAddress,
      isAttending: Boolean(ev.isAttending),
      lat: ev.lat,
      lng: ev.lng,
      isPublic: ev.isPublic,
      isCancelled: ev.isCancelled,
    }));

  return (
    <div className="pt-32 pb-24">
      <div className="container mx-auto px-4 sm:px-6 max-w-7xl">
        <div className="text-center mb-12 animate-fade-up">
          <div className="text-xs uppercase tracking-[0.3em] text-accent mb-3">Activiteiten & Bijeenkomsten</div>
          <h1 className="text-5xl md:text-6xl font-display text-zinc-950 dark:text-white mb-6">Onze Agenda</h1>
          <p className="text-lg md:text-xl text-muted-foreground max-w-2xl mx-auto">
            Blijf op de hoogte van onze activiteiten, raadsvergaderingen en bijeenkomsten in {party.municipalityName}.
          </p>
        </div>

        {/* Interactive Calendar & Map Side-by-Side */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch mb-14">
          {/* Calendar View (Left side) */}
          <div className="lg:col-span-5 flex flex-col">
            <AgendaCalendar
              events={displayedEvents}
              selectedEventId={selectedEventId}
              onSelectEvent={(id) => {
                setSelectedEventId(id);
              }}
              className="h-full mb-0"
            />
          </div>

          {/* Map View (Right side) */}
          <div className="lg:col-span-7 flex flex-col">
            <AgendaMap
              events={mapEvents}
              selectedEventId={selectedEventId}
              onSelectEvent={(id) => {
                setSelectedEventId(id);
              }}
              className="h-full mb-0"
            />
          </div>
        </div>

        {/* Events Heading */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8 max-w-4xl mx-auto">
          <div>
            <h2 className="text-3xl font-display">
              {showExpired ? "Geplande & Verlopen Bijeenkomsten" : "Geplande Bijeenkomsten"}
            </h2>
            <p className="text-xs text-muted-foreground mt-1">
              Klik op &quot;Bekijk op kaart&quot; om de locatie op de interactieve kaart hierboven te bekijken, of &quot;Lees meer&quot; voor alle details.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <div className="text-xs text-muted-foreground bg-secondary/80 px-3 py-1.5 rounded border border-border">
              {upcomingEvents.length} {upcomingEvents.length === 1 ? "gepland evenement" : "geplande evenementen"}
            </div>
            <button
              type="button"
              onClick={() => setShowExpired((prev) => !prev)}
              aria-pressed={showExpired}
              className={`inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded border transition-colors cursor-pointer ${
                showExpired
                  ? "bg-accent text-accent-foreground border-accent shadow-sm"
                  : "bg-card text-foreground border-border hover:bg-secondary/80"
              }`}
            >
              <History className="w-3.5 h-3.5" />
              {showExpired
                ? `Verberg verlopen evenementen (${expiredEvents.length})`
                : `Bekijk verlopen evenementen${expiredEvents.length > 0 ? ` (${expiredEvents.length})` : ""}`}
            </button>
          </div>
        </div>

        {/* Events List */}
        <div className="grid gap-8 max-w-4xl mx-auto">
          {displayedEvents.length === 0 && (
            <div className="text-center py-16 bg-card border border-border rounded-xl text-muted-foreground">
              <Calendar className="w-12 h-12 mx-auto mb-3 opacity-25" />
              <p className="text-base font-medium">Geen geplande evenementen gevonden.</p>
              <p className="text-xs text-muted-foreground/80 mt-1">
                {expiredEvents.length > 0 && !showExpired
                  ? "Er zijn wel verlopen evenementen uit het verleden beschikbaar. Klik op 'Bekijk verlopen evenementen' om ze te tonen."
                  : "Evenementen met een verlopen datum worden standaard niet getoond. Kom binnenkort terug voor nieuwe data en bijeenkomsten."}
              </p>
            </div>
          )}

          {displayedEvents.map((item, index) => {
            const isSelected = selectedEventId === item.id;
            const expired = isEventExpired(item);
            const previewText = item.shortDescription || (item.description ? item.description.replace(/<[^>]*>/g, '') : '');
            return (
              <div
                key={item.id}
                id={`event-${item.id}`}
                className={`bg-card rounded-xl border ${
                  item.isCancelled
                    ? "border-red-500/50 opacity-80"
                    : expired
                    ? "border-border/70 opacity-90"
                    : isSelected
                    ? "border-accent ring-1 ring-accent"
                    : "border-border"
                } overflow-hidden flex flex-col md:flex-row hover-lift animate-fade-up transition-all duration-300`}
                style={{ animationDelay: `${index * 100}ms` }}
              >
                <div className="md:w-1/3 aspect-video md:aspect-auto bg-muted relative min-h-[200px]">
                  {(item.thumbnailUrl || item.backgroundUrl || item.headerUrl || item.image) ? (
                    <img
                      src={item.thumbnailUrl || item.backgroundUrl || item.headerUrl || item.image}
                      alt={item.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-muted-foreground bg-secondary/40">
                      <Calendar className="w-12 h-12 opacity-20 text-accent" />
                    </div>
                  )}
                  <div className="absolute top-4 left-4 bg-background/90 backdrop-blur-sm px-4 py-2 rounded-lg text-center shadow-lg border border-border/50">
                    <div className="text-sm font-semibold text-accent leading-none">
                      {item.date
                        ? new Date(item.date).toLocaleDateString("nl-NL", { month: "short" }).toUpperCase()
                        : "DATUM"}
                    </div>
                    <div className="text-2xl font-display text-primary leading-none mt-1">
                      {item.date ? new Date(item.date).getDate() : "—"}
                    </div>
                  </div>
                </div>

                <div className="p-6 md:p-8 md:w-2/3 flex flex-col justify-center">
                  <div className="flex flex-wrap items-center gap-2 mb-3">
                    <span className="px-2.5 py-1 bg-accent/10 text-accent text-xs font-semibold uppercase tracking-wider rounded-full">
                      {item.isPublic ? "Publiek" : "Alleen voor leden"}
                    </span>
                    {item.isPartnerEvent && item.partnerSource?.siteName ? (
                      <span className="px-2.5 py-1 bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 text-xs font-semibold rounded-full">
                        Partnerpartij: {item.partnerSource.siteName}
                      </span>
                    ) : item.shareWithPartners ? (
                      <span className="px-2.5 py-1 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 text-xs font-semibold rounded-full">
                        Gezamenlijk evenement
                      </span>
                    ) : null}
                    {item.isPublic && item.nonMemberPrice && Number(item.nonMemberPrice) > 0 ? (
                      <span className="px-2.5 py-1 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-xs font-semibold rounded-full">
                        Niet-leden: €{Number(item.nonMemberPrice).toFixed(2)}
                      </span>
                    ) : item.isPublic ? (
                      <span className="px-2.5 py-1 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-xs font-semibold rounded-full">
                        Gratis toegang
                      </span>
                    ) : null}
                    {item.isCancelled && (
                      <span className="px-2.5 py-1 bg-red-500/10 text-red-500 text-xs font-semibold uppercase tracking-wider rounded-full">
                        Gecanceld
                      </span>
                    )}
                    {!item.isCancelled && expired && (
                      <span className="px-2.5 py-1 bg-zinc-500/15 text-zinc-600 dark:text-zinc-400 text-xs font-semibold uppercase tracking-wider rounded-full">
                        Verlopen
                      </span>
                    )}
                  </div>

                  <Link to={`/agenda/${item.id}`} className="hover:text-accent transition-colors">
                    <h3 className="text-2xl font-display mb-3 leading-tight">{item.title}</h3>
                  </Link>

                  <div className="space-y-2 mb-4 text-sm">
                    {item.startTime && (
                      <div className="flex items-center text-muted-foreground">
                        <Clock className="w-4 h-4 mr-3 text-accent shrink-0" />
                        {item.startTime} {item.endTime ? `- ${item.endTime}` : ""}
                      </div>
                    )}

                    <div className="flex items-start text-muted-foreground">
                      <MapPin className="w-4 h-4 mr-3 text-accent shrink-0 mt-0.5" />
                      {item.isAttending ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-foreground/90 font-semibold">
                            {item.fullAddress || item.address}
                          </span>
                          <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold bg-emerald-500/10 px-2.5 py-0.5 rounded-full flex items-center gap-1 border border-emerald-500/20">
                            <CheckCircle2 className="w-3 h-3" /> Aangemeld
                          </span>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-foreground/90 font-medium">
                            Plaats: {item.city || extractCity(item.address)}
                          </span>
                          <span className="text-[11px] text-muted-foreground bg-muted/70 px-2.5 py-0.5 rounded-full border border-border/60 flex items-center gap-1 font-normal">
                            <Lock className="w-3 h-3 text-accent shrink-0" />{" "}
                            {item.isPublic
                              ? "Adres zichtbaar na aanmelden via ledenportaal of e-mail"
                              : "Adres zichtbaar na aanmelden via ledenportaal"}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {previewText && (
                    <p className="text-muted-foreground mb-6 text-sm leading-relaxed line-clamp-3">{previewText}</p>
                  )}

                  <div className="mt-auto pt-2 flex flex-wrap items-center gap-2.5">
                    <button
                      onClick={() => handleAttend(item)}
                      disabled={Boolean(item.isCancelled || (expired && !item.isAttending))}
                      className={`inline-flex items-center justify-center px-5 py-2.5 rounded-full font-semibold text-xs transition-all duration-300 ${
                        item.isCancelled || (expired && !item.isAttending)
                          ? "bg-muted text-muted-foreground cursor-not-allowed"
                          : item.isAttending
                          ? "bg-emerald-600 text-white hover:bg-emerald-700 shadow-md"
                          : "bg-primary text-primary-foreground hover:bg-primary/90 shadow-md"
                      }`}
                    >
                      {item.isCancelled ? (
                        "Evenement Gecanceld"
                      ) : item.isAttending ? (
                        <>
                          <CheckCircle2 className="mr-1.5 w-3.5 h-3.5" />
                          {item.ticketCode ? "Aangemeld (Bekijk Ticket)" : "Aanmelding Bevestigd"}
                        </>
                      ) : expired ? (
                        "Evenement Afgelopen"
                      ) : (
                        <>
                          Meld u aan
                          <ArrowRight className="ml-1.5 w-3.5 h-3.5" />
                        </>
                      )}
                    </button>

                    <Link
                      to={`/agenda/${item.id}`}
                      className="inline-flex items-center justify-center px-4 py-2.5 rounded-full bg-secondary text-foreground hover:bg-secondary/80 border border-border text-xs font-semibold transition-colors shadow-sm"
                    >
                      <BookOpen className="w-3.5 h-3.5 mr-1.5 text-accent" /> Lees meer
                    </Link>

                    <button
                      type="button"
                      onClick={() => handleShareEvent(item)}
                      className="inline-flex items-center justify-center px-4 py-2.5 rounded-full border border-border text-muted-foreground hover:text-foreground hover:bg-muted text-xs font-semibold transition-colors"
                      title="Deel dit evenement via WhatsApp, Facebook, X, Telegram of kopieer link"
                    >
                      <Share2 className="w-3.5 h-3.5 mr-1.5 text-accent" /> Deel dit evenement
                    </button>

                    {item.address && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedEventId(item.id);
                          window.scrollTo({ top: 300, behavior: "smooth" });
                        }}
                        className="inline-flex items-center justify-center px-3.5 py-2.5 rounded-full border border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground text-xs font-semibold transition-colors"
                      >
                        <MapPin className="w-3.5 h-3.5 mr-1.5" /> Bekijk op kaart
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Share Dialog for Agenda */}
      <ShareDialog
        open={shareDialogOpen}
        onOpenChange={setShareDialogOpen}
        title={shareData.title}
        description={shareData.description}
        url={shareData.url}
        imageUrl={shareData.imageUrl}
      />

      {/* Guest Event Registration Modal for Public Events */}
      <GuestEventRegistrationModal
        open={guestModalOpen}
        onOpenChange={setGuestModalOpen}
        event={selectedGuestEvent}
        onSuccess={handleGuestRegistrationSuccess}
      />
    </div>
  );
}
