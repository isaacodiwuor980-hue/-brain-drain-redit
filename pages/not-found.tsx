import { Link } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AlertCircle, Home, Library } from "lucide-react";

export default function NotFound() {
  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-background text-foreground p-4">
      <Card className="w-full max-w-md">
        <CardContent className="pt-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="h-8 w-8 text-destructive shrink-0" aria-hidden />
            <h1 className="text-2xl font-bold">404 Page Not Found</h1>
          </div>

          <p className="text-sm text-muted-foreground">
            The page you&apos;re looking for doesn&apos;t exist or may have moved.
          </p>

          <div className="flex flex-wrap gap-2 pt-2">
            <Button asChild className="gap-2">
              <Link href="/">
                <Home className="w-4 h-4" aria-hidden />
                Return to Home
              </Link>
            </Button>
            <Button asChild variant="outline" className="gap-2">
              <Link href="/library">
                <Library className="w-4 h-4" aria-hidden />
                Browse Brains
              </Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
