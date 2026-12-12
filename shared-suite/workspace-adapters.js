/* Preserve native documents rather than treating every AI proposal as a backup. */
(function(){'use strict';const A=window.SuiteAgentAdapter,C=SuiteWorkspaceCore,path=location.pathname;
let adapter;if(path.includes('/codeiX/'))adapter={name:'codeiX',schema:{description:'Native CodeixProject document: {version,name,files:[{path,content}]}.'},snapshot:()=>C.copy(project),validate:v=>CodeixProject.validate(v),restore:v=>{window.CodeixDisconnectWorkspace?.();checkpoint();project=v;active=project.files[0]?.path||null;tabs=active?[active]:[];save();render();}};
else if(!A)return;
else if(A.name==='photiX')adapter={name:A.name,schema:A.schema,snapshot:()=>C.copy(A.snapshot()),validate:async v=>{const checked=PhotiXModel.validate(v),image=await decode(checked.image);if(image.width!==checked.width||image.height!==checked.height)throw Error('Project image dimensions do not match its document.');return checked;},restore:A.restore};
else if(A.name==='vidiX')adapter={name:A.name,schema:{description:'Native vidiX backup: {project,assets}; includes embedded media.'},snapshot:()=>C.copy(snapshot()),validate:readBundle,restore:v=>{checkpoint();restore(v);}};
else if(A.name==='reportiX')adapter={name:A.name,schema:{description:'Complete reportiX research: query, brief, source library, selected IDs, report, evidence, research log and settings.'},snapshot:()=>{form();return C.copy(state);},validate:validateState,restore:v=>{state=v;inputs();save();renderSources();renderLog();renderReport();}};
else adapter={name:A.name,schema:A.nativeSchema||A.schema,snapshot:()=>C.copy((A.nativeSnapshot||A.snapshot).call(A)),validate:async(v,before)=>{return (A.validateImport||A.validate).call(A,v,before);},beforeRestore:A.beforeApply,restore:A.restore};
const busyCheck=()=>A?.isBusy?.()||(typeof busy!=='undefined'&&!!busy)||(typeof gesture!=='undefined'&&!!gesture)||(typeof controller!=='undefined'&&!!controller)||(typeof preparing!=='undefined'&&!!preparing)||!!document.querySelector('#sai-send:disabled,#send:disabled');adapter.isBusy=busyCheck;
window.SuiteWorkspaceAdapter=adapter;
})();
