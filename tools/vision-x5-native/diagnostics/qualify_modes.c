/* Private engineering qualification; owns its pipeline and always restores. */
#include "../x5_camera_backend.c"
static unsigned char *image;
static int frame(void *ctx, const char *phase) {
    x5w_frame_info info = {0}; int ret=x5w_frame(ctx,0,image,64*1024*1024,&info);
    printf("{\"phase\":\"%s\",\"sdkCode\":%d,\"frameId\":%llu,\"timestampNs\":%llu}\n",phase,ret,(unsigned long long)info.frame_id,(unsigned long long)info.timestamp_ns);fflush(stdout);return ret;
}
#define QUALIFY(NAME,TYPE,GET,SET,ID) do { \
 TYPE original={0},a,b,wanted,actual; int ret=GET(ctx->isp,&original); \
 memset(&a,0xa5,sizeof(a)); memset(&b,0x5a,sizeof(b)); \
 int ga=GET(ctx->isp,&a),gb=GET(ctx->isp,&b); \
 printf("{\"module\":\"" NAME "\",\"phase\":\"getter\",\"sdkCode\":%d,\"sentinelCodes\":[%d,%d],\"modes\":[%d,%d,%d]}\n",ret,ga,gb,(int)original.mode,(int)a.mode,(int)b.mode);fflush(stdout); \
 if(ret||ga||gb||!x5w_mode_valid(original.mode)||a.mode!=original.mode||b.mode!=original.mode){failures++;break;} \
 wanted=original; wanted.mode=original.mode==HBN_ISP_MODE_AUTO?HBN_ISP_MODE_MANUAL:HBN_ISP_MODE_AUTO; \
 int set=SET(ctx->isp,&wanted);memset(&actual,0x5a,sizeof(actual));int get=GET(ctx->isp,&actual); \
 int fresh=frame(ctx,NAME "-changed"); int changedMatch=!get&&actual.mode==wanted.mode; TYPE freshActual; memset(&freshActual,0xa5,sizeof(freshActual)); int fg=GET(ctx->isp,&freshActual); changedMatch=changedMatch&&!fg&&freshActual.mode==wanted.mode; \
 printf("{\"module\":\"" NAME "\",\"phase\":\"changed\",\"setCode\":%d,\"getCode\":%d,\"expectedMode\":%d,\"actualMode\":%d}\n",set,get,(int)wanted.mode,(int)actual.mode);fflush(stdout); \
 int restore=SET(ctx->isp,&original); memset(&actual,0xa5,sizeof(actual));int rg=GET(ctx->isp,&actual); \
 TYPE normalizedOriginal=original, normalizedActual=actual; \
 int n1=x5w_module_normalize(ID,&normalizedOriginal,sizeof(TYPE)),n2=x5w_module_normalize(ID,&normalizedActual,sizeof(TYPE)); \
 int match=!n1&&!n2&&!memcmp(&normalizedOriginal,&normalizedActual,sizeof(TYPE)); \
 int rf=frame(ctx,NAME "-restored"); \
 printf("{\"module\":\"" NAME "\",\"phase\":\"restored\",\"setCode\":%d,\"getCode\":%d,\"expectedMode\":%d,\"actualMode\":%d,\"normalizedMatch\":%s}\n",restore,rg,(int)original.mode,(int)actual.mode,match?"true":"false");fflush(stdout); \
 if(set||get||fresh||!changedMatch||restore||rg||rf||!match||actual.mode!=original.mode) failures++; \
 if(restore||rg||!match) {recovery=0;goto cleanup;} \
 } while(0)
int main(int argc, char **argv){
 if (argc != 3 || (strcmp(argv[2], "0") != 0 && strcmp(argv[2], "2") != 0) || x5w_config_supported(argv[1], atoi(argv[2])) != 0) { fprintf(stderr, "Usage: qualify_modes imx415-30fps-{2,4}lane {0,2}\n"); return 2; }
 setbuf(stdout,NULL);int failures=0,recovery=1,ret;void *opaque=NULL;image=malloc(64*1024*1024);if(!image)return 2;
 ret=x5w_open(argv[1],atoi(argv[2]),&opaque);printf("{\"phase\":\"open\",\"sdkCode\":%d}\n",ret);if(ret){failures++;goto cleanup;} 
 ret=x5w_start(opaque);printf("{\"phase\":\"start\",\"sdkCode\":%d}\n",ret);if(ret){failures++;goto cleanup;}
 x5w_context *ctx=context(opaque);if(frame(ctx,"initial")){failures++;goto cleanup;}
 QUALIFY("exposure",hbn_isp_exposure_attr_t,hbn_isp_get_exposure_attr,hbn_isp_set_exposure_attr,0);
 QUALIFY("awb",hbn_isp_awb_attr_t,hbn_isp_get_awb_attr,hbn_isp_set_awb_attr,1);
 QUALIFY("cproc",hbn_isp_cproc_attr_t,hbn_isp_get_cproc_attr,hbn_isp_set_cproc_attr,3);
cleanup:
 if(opaque){int stop=x5w_stop(opaque);int close=x5w_close(opaque);printf("{\"phase\":\"cleanup\",\"stopCode\":%d,\"closeCode\":%d,\"recoveryConfirmed\":%s}\n",stop,close,recovery?"true":"false");if(stop||close)failures++;}free(image);return failures?1:0;}
