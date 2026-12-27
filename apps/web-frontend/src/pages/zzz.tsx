import EventCalendar from '@/components/EventCalendar';
import type { CalendarActivity } from '@/components/EventCalendar/CalendarType';
import Loading from '@/components/Loading';
import { BACKEND_URL, toMihoyoImageProxyUrl } from '@/services/note';
import axios from 'axios';
import dayjs from 'dayjs';
import { useState } from 'react';
import { useQuery } from 'react-query';

function Zzz() {
  const [eventData, setEventData] =
    useState<CalendarActivity[]>();
  const { isFetching } = useQuery({
    queryKey: ['Zzz'],
    queryFn: () => axios(`${BACKEND_URL}/zzz`),
    onSuccess(data: any) {
      setEventData(
        data?.data?.data
          ?.filter((item: CalendarActivity) => Boolean(item.start_time))
          .map((item: CalendarActivity) => ({
            ...item,
            banner: toMihoyoImageProxyUrl(item.banner)
          }))
      );
    }
  });
  // 检验日历组件
  return (
    <>
      {isFetching ? (
        <Loading />
      ) : (
        <EventCalendar
          {...{
            value: dayjs(),
            activity: eventData ?? []
          }}
        />
      )}
    </>
  );
}

export default Zzz;
