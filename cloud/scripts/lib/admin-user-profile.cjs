const managedAttributes = [
  { name:'phone_number',displayName:'${phoneNumber}',permissions:{view:['admin','user'],edit:['admin','user']},validations:{length:{max:32}} },
  { name:'phone_number_verified',displayName:'Phone verification',permissions:{view:['admin','user'],edit:['admin']},validations:{length:{max:5}} },
  { name:'zoneinfo',displayName:'${zoneinfo}',permissions:{view:['admin','user'],edit:['admin','user']},validations:{length:{max:80}} },
  { name:'picture',displayName:'${picture}',permissions:{view:['admin','user'],edit:['admin','user']},validations:{length:{max:2048}} },
];
function managedProfile(profile){
  const result=structuredClone(profile);
  for(const attribute of result.attributes||[]){
    if(['firstName','lastName'].includes(attribute.name))delete attribute.required;
  }
  for(const attribute of managedAttributes){
    const index=result.attributes.findIndex(item=>item.name===attribute.name);
    if(index<0)result.attributes.push(attribute);
    else result.attributes[index]={...result.attributes[index],permissions:attribute.permissions};
  }
  return result;
}
function installRealmProfile(realm){
  const provider='org.keycloak.userprofile.UserProfileProvider';
  realm.components||={};
  const components=realm.components[provider]||[];
  let component=components.find(item=>item.providerId==='declarative-user-profile');
  if(!component){component={name:'declarative-user-profile',providerId:'declarative-user-profile',config:{}};components.push(component);}
  const current=component.config?.['kc.user.profile.config']?.[0];
  const profile=current?JSON.parse(current):{attributes:[
    {name:'username',displayName:'${username}',permissions:{view:['admin','user'],edit:['admin','user']},validations:{length:{min:3,max:254}}},
    {name:'email',displayName:'${email}',required:{roles:['user']},permissions:{view:['admin','user'],edit:['admin','user']},validations:{email:{},length:{max:254}}},
    {name:'firstName',displayName:'${firstName}',permissions:{view:['admin','user'],edit:['admin','user']},validations:{length:{max:120}}},
    {name:'lastName',displayName:'${lastName}',permissions:{view:['admin','user'],edit:['admin','user']},validations:{length:{max:120}}},
  ],groups:[]};
  component.config={...(component.config||{}),'kc.user.profile.config':[JSON.stringify(managedProfile(profile))]};
  realm.components[provider]=components;
  return realm;
}
module.exports={managedProfile,installRealmProfile};
