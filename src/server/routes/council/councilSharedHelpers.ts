export function enrichTopicWithMemberData(t: any, db: any) {
  if (!t) return t;
  const fractieleden = Array.isArray(db.fractieleden) ? db.fractieleden : [];
  const users = Array.isArray(db.users) ? db.users : [];

  let assignedMemberAvatar: string | null = null;
  let assignedMemberRole: string | null = null;
  let assignedMemberId: string | null = null;

  if (t.assignedTo || t.assignedName) {
    const user = users.find((u: any) => u.username === t.assignedTo || u.id === t.assignedTo);
    const fullName = user?.fullName || t.assignedName || t.assignedTo;

    const f = fractieleden.find(
      (item: any) =>
        (t.assignedTo && (item.linkedUserId === t.assignedTo || item.linkedUsername === t.assignedTo)) ||
        (user && (item.linkedUserId === user.id || item.linkedUsername === user.username)) ||
        (fullName && item.name && item.name.toLowerCase().trim() === fullName.toLowerCase().trim()) ||
        (t.assignedTo && item.name && item.name.toLowerCase().trim() === t.assignedTo.toLowerCase().trim()) ||
        (t.assignedName && item.name && item.name.toLowerCase().trim() === t.assignedName.toLowerCase().trim())
    );

    if (f) {
      assignedMemberAvatar = f.imgUrl || f.img || null;
      assignedMemberRole = f.role || (f.type === "burgerraadslid" ? "Burgerraadslid" : "Raadslid");
      assignedMemberId = f.id || null;
    } else if (user) {
      assignedMemberAvatar =
        user.avatarUrl || user.photo || (user.fullName?.toLowerCase().includes("sammy") ? "/assets/sammy.webp" : null);
      assignedMemberRole =
        user.role === "admin" ? "Fractievoorzitter" : user.role === "raadslid" ? "Raadslid" : "Fractielid";
    } else if (fullName?.toLowerCase().includes("sammy")) {
      assignedMemberAvatar = "/assets/sammy.webp";
      assignedMemberRole = "Fractievoorzitter";
    }
  }

  return {
    ...t,
    assignedMemberAvatar:
      assignedMemberAvatar || (t.assignedName?.toLowerCase().includes("sammy") ? "/assets/sammy.webp" : null),
    assignedMemberRole:
      assignedMemberRole ||
      (t.assignedName?.toLowerCase().includes("sammy") ? "Fractievoorzitter" : t.assignedTo ? "Fractielid" : null),
    assignedMemberId: assignedMemberId || null,
  };
}

export function getTopicMunicipality(_topic: any): "steenwijkerland" {
  return "steenwijkerland";
}

export function resolveRequestMunicipality(_req: any): "steenwijkerland" {
  return "steenwijkerland";
}

export const COUNCIL_PRIVILEGED_ROLES = new Set([
  "admin",
  "superadmin",
  "raadslid",
  "fractielid",
  "voorzitter",
  "secretaris",
  "penningmeester",
  "bestuur",
  "key-user",
  "key_user",
]);

export function hasCouncilOrBoardPrivileges(user: any): boolean {
  if (!user || !user.role) return false;
  return COUNCIL_PRIVILEGED_ROLES.has(String(user.role).trim().toLowerCase());
}
