import { useNotifications } from "@/hooks/use-notifications";
import { formatDistanceToNow } from "date-fns";
import { idb } from "@/lib/db";
import type { Post } from "@/lib/types";
import { useToast } from "@/hooks/use-toast";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { CheckCheck, MessageCircle, Heart, Zap, AtSign, BellOff, ShieldAlert } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useLocation } from "wouter";
import { useAppNavigation } from "@/components/layout/navigation-context";
import { useAuth } from "@/components/auth/AuthContext";
import { canReadCachedPost } from "@/lib/local-record-policy";

export function NotificationsPage() {
  const { notifications, markAsRead, markAllAsRead } = useNotifications();
  const [, setLocation] = useLocation();
  const navigate = useAppNavigation();
  const { toast } = useToast();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;

  // Filter tabs (All / Unread / Mentions) intentionally removed per the
  // dry-state design goal — the page just shows every notification in
  // reverse-chronological order. "Mark all read" stays for one-tap
  // triage. This saves vertical space and removes an engagement-tax UI.
  const filteredNotifications = [...notifications].sort((a, b) => b.createdAt - a.createdAt);

  const unreadCount = notifications.filter(n => !n.read).length;

  const getIcon = (type: string) => {
    switch (type) {
      case "reply": return <MessageCircle className="w-4 h-4 text-blue-500" />;
      case "reaction": return <Heart className="w-4 h-4 text-red-500" />;
      case "brain_run": return <Zap className="w-4 h-4 text-yellow-500" />;
      case "mention": return <AtSign className="w-4 h-4 text-green-500" />;
      case "moderation": return <ShieldAlert className="w-4 h-4 text-amber-500" />;
      default: return <MessageCircle className="w-4 h-4" />;
    }
  };

  const handleNotificationClick = async (notif: { id: string; read?: boolean; postId?: string; type: string }) => {
    try {
      // A stale, foreign, malformed, or unreadable cached post must not become
      // a deep link. Storage errors are not evidence that a post is missing.
      if (notif.postId) {
        const post = await idb.getStrict<Post>("posts", notif.postId);
        if (!post || !canReadCachedPost(post, ownerId)) {
          toast({
            title: "That content is no longer available",
            description: "Opening your home feed instead.",
          });
          setLocation("/");
          return;
        }
      }

      if (!notif.read) await markAsRead(notif.id);

      // A rule notice is the whole message; there is nowhere else to go.
      if (notif.type === "moderation") return;

      if (notif.postId) {
        setLocation(`/?postId=${encodeURIComponent(notif.postId)}`);
      } else if (notif.type === "brain_run") {
        navigate("/library");
      } else {
        setLocation("/");
      }
    } catch {
      toast({
        title: "Could not open this notification",
        description: "Local data could not be verified. Try again when storage is available.",
        variant: "destructive",
      });
    }
  };

  return (
    <div className="max-w-3xl mx-auto h-full flex flex-col bg-background">
      {/* Sticky Header with blurred background */}
      <div role="status" className="border-b border-border/50 bg-muted/30 px-4 py-1.5 text-[11px] leading-snug text-muted-foreground">
        Notifications are stored on this device only. Server delivery and cross-device synchronization are not enabled.
      </div>
      <div className="sticky top-0 z-10 bg-background/80 backdrop-blur-xl border-b border-border/40 pb-0">
        <div className="px-4 py-3 flex items-center justify-between">
          <h1 className="text-xl font-extrabold tracking-tight text-foreground">Notifications</h1>
          <Button
            variant="outline"
            size="sm"
            className="rounded-full h-8 text-xs font-bold border-border cursor-pointer"
            onClick={() => markAllAsRead()}
            disabled={unreadCount === 0}
            aria-label="Mark all notifications as read"
          >
            <CheckCheck className="w-3.5 h-3.5 mr-1.5" />
            Mark all read
          </Button>
        </div>
        {unreadCount > 0 && (
          <div className="px-4 pb-2 text-xs text-muted-foreground">
            {unreadCount} unread
          </div>
        )}
      </div>

      <ScrollArea className="flex-1">
        <div className="divide-y divide-border/50">
          {filteredNotifications.length === 0 ? (
            // F8: replaced bare "No notifications found." with an illustrated
            // empty state matching the HomeFeed pattern. Icon + heading +
            // supportive copy + a CTA that routes the user back to the feed
            // where notifications are generated. Empty states are a prime
            // retention surface — a dead-end here costs D1 retention.
            <div className="p-12 text-center space-y-4 max-w-sm mx-auto">
              <div className="w-16 h-16 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto">
                <BellOff className="w-8 h-8" />
              </div>
              <h3 className="font-bold text-lg text-foreground">You're all caught up</h3>
              <p className="text-sm text-muted-foreground leading-relaxed">
                Only device-local notifications appear here until server-side notification delivery is enabled.
              </p>
              <Button
                variant="outline"
                size="sm"
                className="rounded-full"
                onClick={() => setLocation("/")}
              >
                Browse the feed
              </Button>
            </div>
          ) : (
            filteredNotifications.map((notif) => (
              <button
                type="button"
                key={notif.id}
                className={`w-full text-left p-4 hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring transition-colors flex gap-4 cursor-pointer ${!notif.read ? 'bg-accent/10' : ''}`}
                onClick={() => handleNotificationClick(notif)}
              >
                <div className="relative">
                  <Avatar>
                    <AvatarFallback>{(notif.actorName || "?").substring(0, 2).toUpperCase()}</AvatarFallback>
                  </Avatar>
                  <div className="absolute -bottom-1 -right-1 bg-background rounded-full p-0.5 border border-border">
                    {getIcon(notif.type)}
                  </div>
                </div>
                <div className="flex-1 space-y-1">
                  <p className="text-sm">
                    <span className="font-semibold">{notif.actorName}</span> {notif.content}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDistanceToNow(notif.createdAt, { addSuffix: true })}
                  </p>
                </div>
                {!notif.read && (
                  <div className="w-2 h-2 rounded-full bg-primary mt-2 flex-shrink-0" />
                )}
              </button>
            ))
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
