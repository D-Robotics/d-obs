/* Isolated syscall/clock shim; no hardware qualification. */
#define _GNU_SOURCE
#include <stdint.h>
#include <assert.h>
static uint64_t now_ns = 1;
static uint64_t test_clock(void) { return now_ns; }
static void test_pause(void) { now_ns += 1000000; }
#define X5W_GPIO_CLOCK_NS test_clock
#define X5W_GPIO_PAUSE test_pause
#define X5W_GPIO_LOG(field, attempts, elapsed, ok) ((void)(field), (void)(attempts), (void)(elapsed), (void)(ok))
#define X5W_GPIO_RETRY_TEST 1
#include "../x5_gpio_permission_wait.c"
static int calls, fail_count, failure = EACCES, requested_flags;
static mode_t requested_mode;
static int actual_open(const char *path, int flags, ...)
{
    assert(path); ++calls; requested_flags = flags;
    va_list ap; va_start(ap,flags);
#ifdef __APPLE__
    requested_mode = (mode_t)va_arg(ap, int);
#else
    requested_mode = va_arg(ap, mode_t);
#endif
    va_end(ap);
    if (calls <= fail_count) { errno = failure; return -1; }
    return 42; /* Descriptor only from this explicit isolated syscall fixture. */
}
static void reset(int count, int error) { calls = 0; fail_count = count; failure = error; now_ns = 1; x5w_gpio_permission_wait_begin(); }
int main(void)
{
    const char *path = "/sys/class/gpio/gpio351/direction";
    reset(150,EACCES);
    assert(gpio_open_qualified(actual_open,path,O_WRONLY,0,1)==42 && calls==151 && now_ns==150000001);
    reset(9000,EACCES);
    assert(gpio_open_qualified(actual_open,path,O_WRONLY,0,1)==-1 && errno==EACCES && calls==3001 && now_ns==3000000001);
    for (int i = 0; i < 100; ++i) assert(gpio_open_qualified(actual_open,path,O_WRONLY,0,1)==-1 && errno==EACCES);
    assert(calls==3101 && now_ns==3000000001); /* No multiplication by SDK retries. */
    x5w_gpio_permission_wait_begin();fail_count=calls+150;
    assert(gpio_open_qualified(actual_open,path,O_WRONLY,0,1)==42 && now_ns==3150000001);
    reset(3,ENOENT);
    assert(gpio_open_qualified(actual_open,path,O_WRONLY,0,1)==-1 && errno==ENOENT && calls==1);
    reset(3,EACCES);
    assert(gpio_open_qualified(actual_open,path,O_RDONLY,0,1)==-1 && calls==1);
    reset(3,EACCES);
    assert(gpio_open_qualified(actual_open,path,O_WRONLY,0,0)==-1 && calls==1);
    reset(3,EACCES);
    assert(gpio_open_qualified(actual_open,"/sys/class/gpio/gpio352/direction",O_WRONLY,0,1)==-1 && calls==1);
    reset(3,EACCES);
    assert(gpio_open_qualified(actual_open,"/private/other",O_WRONLY|O_CREAT,0600,1)==-1 && calls==1 && requested_mode==0600 && requested_flags==(O_WRONLY|O_CREAT));
    reset(0,0);
    assert(gpio_open_qualified(actual_open,path,O_WRONLY,0,1)==42 && calls==1);
    puts("GPIO351 permission wait: real-descriptor forwarding, strict path/mode, errno and shared 3s deadline PASS (isolated syscall shim)");
    return 0;
}
