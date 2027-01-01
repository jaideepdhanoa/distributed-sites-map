import Wordmark from "./Wordmark";

export default function AppLoading({ destination = "Workspace" }: { destination?: string }) {
  if (destination === "NDAs") return (
    <main className="app-boot" data-testid="app-loading" aria-busy="true" aria-label="Loading NDAs">
      <header className="bar">
        <div className="top">
          <Wordmark level="p" />
          <span className="paper-btn">NDAs <span className="skeleton nda-skel count" data-testid="nda-count-hold" /></span>
        </div>
      </header>
      <div className="map-stage">
        <aside className="nda-pane" aria-label="NDA queue">
          <div className="layers-bar nda-bar"><span className="skeleton nda-skel wide" /></div>
          <div className="nda-tabs" aria-hidden="true">
            <span className="skeleton nda-skel" />
            <span className="skeleton nda-skel" />
            <span className="skeleton nda-skel" />
            <span className="skeleton nda-skel" />
          </div>
          <ul className="nda-list">
            {[0, 1, 2, 3, 4].map((item) => (
              <li key={item} className="nda-row nda-hold">
                <span className="skeleton nda-skel" />
                <span className="skeleton nda-skel wide" />
                <span className="skeleton nda-skel" />
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </main>
  );
  return (
    <main className="app-boot" data-testid="app-loading" aria-busy="true">
      <header className="bar">
        <div className="top">
          <Wordmark level="p" />
          <span className="skeleton nda-skel wide" />
        </div>
        <nav className="workspace-jobs" aria-hidden="true">
          <span className="chip">Explore</span>
          <span className="chip">Pipeline</span>
          <span className="chip">Shortlist</span>
          <span className="workspace-more-desktop">
            <span className="chip">Depot candidates</span>
            <span className="chip">Compare</span>
            <span className="chip">My work</span>
          </span>
          <span className="chip">Review</span>
          <span className="chip workspace-more-phone">More</span>
        </nav>
      </header>
      <div className="map-skeleton" role="status">
        <span className="sr">Loading {destination.toLowerCase()}</span>
        <span className="map-skeleton-pin" />
        <span className="map-skeleton-pin far" />
      </div>
    </main>
  );
}
