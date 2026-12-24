import { useEffect } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { pageAfter, type IsPage } from '@/app/page-after';
import { announceReturn, type ProviderReturn } from '@/auth/provider-return';
import { Refusal } from '@/components/refusal';
import { Button } from '@/components/ui/button';
import { refusalText } from '@/data/sessions/sign-in-methods';
import { PublicPage } from '@/layout/public-page';

const DONE = { link: 'Identity linked', reauthentication: 'Confirmed' };
const REFUSED = { link: 'Identity not linked', reauthentication: 'Not confirmed' };

const purposeOf = (value: string | null): ProviderReturn['purpose'] => (value === 'link' || value === 'reauthentication' ? value : null);

/** where a provider sends back someone already signed in: in a window apart, or, with `next`, in the page that was left */
export function ProviderReturnPage({ isPage }: { isPage: IsPage }) {
    const [params] = useSearchParams();
    const purpose = purposeOf(params.get('purpose'));
    const refused = params.get('refused') ?? (purpose ? null : 'expired');
    const next = params.get('next');
    const apart = next === null;
    useEffect(() => {
        if (apart) {
            announceReturn({ purpose, refused });
            if (!refused) {
                window.close();
            }
        }
    }, [apart, purpose, refused]);

    const back = pageAfter(next, isPage);
    if (!apart && !refused) {
        return <Navigate to={back} replace />;
    }
    return (
        <PublicPage title={purpose ? (refused ? REFUSED : DONE)[purpose] : 'Not finished'}>
            <div className="grid gap-4">
                <Refusal text={refusalText(refused)} />
                {apart ? (
                    <>
                        <p className="text-sm text-muted-foreground">Go on in the window you came from.</p>
                        <Button variant="outline" onClick={() => window.close()}>
                            Close this window
                        </Button>
                    </>
                ) : (
                    <Button asChild variant="outline">
                        <Link to={back} replace>
                            Go back
                        </Link>
                    </Button>
                )}
            </div>
        </PublicPage>
    );
}
