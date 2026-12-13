import { LOCAL_HOST, selectHost } from "../../api/hosts";
import { useSelectedHost } from "../../api/host-store";
import { dropEtags, queryClient } from "../../api/queries";
import { HostRow } from "./HostRow";
import type { HostBuild } from "./use-host-builds";

export function HostsTable({ hosts }: { hosts: HostBuild[] }) {
  const selected = useSelectedHost();
  const view = (host: HostBuild): void => {
    selectHost(host.id === LOCAL_HOST.id ? LOCAL_HOST : { id: host.id, name: host.name });
    dropEtags();
    void queryClient.clear();
  };
  return (
    <section aria-labelledby="updates-hosts-title" className="updates-section">
      <div className="section-heading"><h2 id="updates-hosts-title">Hosts</h2><span className="mono">{hosts.length}</span></div>
      <div className="updates-table-wrap">
        <table className="updates-table">
          <thead>
            <tr><th scope="col">Host</th><th scope="col">Version</th><th scope="col">Behind</th><th scope="col">Status</th><th scope="col"><span className="visually-hidden">Update</span></th></tr>
          </thead>
          <tbody>
            {hosts.map((host) => <HostRow key={host.id} host={host} viewing={selected.id === host.id} onView={() => view(host)} />)}
          </tbody>
        </table>
      </div>
    </section>
  );
}
