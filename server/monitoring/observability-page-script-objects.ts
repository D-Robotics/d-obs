import { OPS_OBSERVABILITY_OBJECT_WORKSPACE_SCRIPT } from './observability-page-object-workspace.js';

export const OPS_OBSERVABILITY_SCRIPT_OBJECTS = `      function objectSelectionKey(item){return [item.team||'',item.objectType||'',item.objectId].join('\\u0000')}
      function objectTitle(item){return item.profile?.displayName||item.objectName||item.objectId}
      function objectSubtitle(item){const parts=[];if(item.team)parts.push('团队 '+item.team);if(item.objectType)parts.push('类型 '+item.objectType);if(item.profile?.ownerTeam)parts.push('负责人 '+item.profile.ownerTeam);return parts.length?parts.join(' · '):'未标注团队 / 类型'}
      function objectDetailTitle(detail){return detail.object.profile?.displayName||detail.object.objectName||detail.object.objectId}
      function objectDetailSubtitle(detail){const parts=[];if(detail.object.team)parts.push('团队 '+detail.object.team);if(detail.object.objectType)parts.push('类型 '+detail.object.objectType);if(detail.object.profile?.updatedBy)parts.push('更新人 '+detail.object.profile.updatedBy);return parts.length?parts.join(' · '):'对象详情'}
      function objectMatches(item,search){if(!search)return true;const haystack=[item.objectId,item.objectName,item.team,item.objectType,item.profile?.displayName,item.profile?.ownerTeam,item.profile?.description,...(item.profile?.labels||[])].map(value=>String(value||'').toLowerCase()).join(' ');return haystack.includes(search)}
${OPS_OBSERVABILITY_OBJECT_WORKSPACE_SCRIPT}
`;
